import base64
import binascii
import io
import json
import logging
import os
import shutil
from contextlib import contextmanager
from datetime import date, datetime, timezone
from decimal import Decimal
from pathlib import Path, PurePosixPath
from tempfile import mkdtemp
from threading import Lock
from typing import Any, Iterator
from zipfile import BadZipFile, ZipFile, ZIP_DEFLATED

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
from sqlalchemy import Date, DateTime, Numeric, func, select, text
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import Base
from app.poller import make_cloud
from app.poller_runtime import reload_active_poller
from app.schemas import TuyaConfigMutationOut, TuyaConfigOut, TuyaConfigTestOut, TuyaConfigUpdate
from app.settings import (
    TUYA_API_KEY_KEY,
    TUYA_API_REGION_KEY,
    TUYA_API_SECRET_KEY,
    TUYA_DEVICE_ID_KEY,
    TUYA_DEVICE_IP_KEY,
    get_tuya_config_status,
    resolve_tuya_config,
    upsert_tuya_config,
)

router = APIRouter(prefix="/admin", tags=["admin"])

BACKUP_FORMAT_VERSION = 1
BACKUP_APP_NAME = "litterbox"
UPLOADS_ROOT = Path(os.getenv("UPLOADS_DIR", "uploads")).resolve()
MAX_RESTORE_ARCHIVE_BYTES = int(os.getenv("MAX_RESTORE_ARCHIVE_BYTES", str(100 * 1024 * 1024)))
RESTORE_WORKSPACE_PREFIX = ".litterbox-restore-"
BACKUP_RESTORE_LOCK = Lock()
logger = logging.getLogger(__name__)


class RestoreArtifactIn(BaseModel):
    archive_data: str


class RestoreRequestIn(RestoreArtifactIn):
    confirm: bool = False


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _get_schema_revision(db: Session) -> str | None:
    try:
        row = db.execute(text("SELECT version_num FROM alembic_version LIMIT 1")).first()
    except Exception:
        return None
    return str(row[0]) if row else None


def _json_value(value: Any) -> Any:
    if isinstance(value, datetime):
        return value.astimezone(timezone.utc).isoformat()
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, Decimal):
        return str(value)
    return value


def _db_export(db: Session) -> dict[str, list[dict[str, Any]]]:
    export: dict[str, list[dict[str, Any]]] = {}
    for table in Base.metadata.sorted_tables:
        stmt = table.select()
        if table.name == "app_settings":
            stmt = stmt.where(table.c.is_secret.is_(False))
        rows = db.execute(stmt.order_by(*table.primary_key.columns)).mappings().all()
        export[table.name] = [
            {column.name: _json_value(row[column.name]) for column in table.columns}
            for row in rows
        ]
    return export


def _metadata(db: Session) -> dict[str, Any]:
    return {
        "format_version": BACKUP_FORMAT_VERSION,
        "app": BACKUP_APP_NAME,
        "created_at": _utc_now().isoformat(),
        "schema_revision": _get_schema_revision(db),
        "secrets_excluded": ["app_settings"],
    }


def _assert_safe_archive_path(name: str) -> PurePosixPath:
    path = PurePosixPath(name)
    if not path.parts or path.is_absolute() or any(part in ("", ".", "..") for part in path.parts):
        raise HTTPException(status_code=400, detail=f"Unsafe archive path: {name}")
    if path.parts[0] not in {"metadata.json", "database.json", "uploads"}:
        raise HTTPException(status_code=400, detail=f"Unexpected archive path: {name}")
    if path.parts[0] in {"metadata.json", "database.json"} and len(path.parts) != 1:
        raise HTTPException(status_code=400, detail=f"Unexpected archive path: {name}")
    if path.parts[0] == "uploads" and len(path.parts) > 1 and path.parts[1].startswith(RESTORE_WORKSPACE_PREFIX):
        raise HTTPException(status_code=400, detail="Backup archive contains a reserved restore workspace path")
    return path


def _read_archive(archive_bytes: bytes) -> tuple[dict[str, Any], dict[str, list[dict[str, Any]]], list[str]]:
    if len(archive_bytes) > MAX_RESTORE_ARCHIVE_BYTES:
        raise HTTPException(status_code=413, detail="Restore archive is too large")

    try:
        with ZipFile(io.BytesIO(archive_bytes)) as archive:
            entries = archive.infolist()
            for entry in entries:
                _assert_safe_archive_path(entry.filename)
            names = [info.filename for info in entries if not info.is_dir()]
            if "metadata.json" not in names or "database.json" not in names:
                raise HTTPException(status_code=400, detail="Backup archive must contain metadata.json and database.json")
            metadata = json.loads(archive.read("metadata.json"))
            database = json.loads(archive.read("database.json"))
    except HTTPException:
        raise
    except (BadZipFile, json.JSONDecodeError, OSError, KeyError):
        raise HTTPException(status_code=400, detail="Restore archive is not a valid backup")

    if metadata.get("format_version") != BACKUP_FORMAT_VERSION:
        raise HTTPException(status_code=400, detail="Backup format version is not supported")
    if metadata.get("app") != BACKUP_APP_NAME:
        raise HTTPException(status_code=400, detail="Backup was not created by this application")
    if not isinstance(database, dict):
        raise HTTPException(status_code=400, detail="Backup database export is malformed")

    expected_tables = {table.name for table in Base.metadata.sorted_tables}
    if set(database) != expected_tables:
        raise HTTPException(status_code=400, detail="Backup database tables do not match this application")
    for table_name, rows in database.items():
        if not isinstance(rows, list):
            raise HTTPException(status_code=400, detail=f"Backup table {table_name} is malformed")

    upload_names = [name for name in names if name.startswith("uploads/")]
    return metadata, database, upload_names


def _decode_archive(archive_data: str) -> bytes:
    encoded = archive_data
    if "," in encoded and encoded.startswith("data:"):
        encoded = encoded.split(",", 1)[1]
    try:
        return base64.b64decode(encoded, validate=True)
    except (binascii.Error, ValueError):
        raise HTTPException(status_code=400, detail="Restore archive must be base64 encoded")


def _coerce_value(column, value: Any) -> Any:
    if value is None:
        return None
    column_type = getattr(column.type, "impl", column.type)
    if isinstance(column_type, DateTime):
        return datetime.fromisoformat(value)
    if isinstance(column_type, Date):
        return date.fromisoformat(value)
    if isinstance(column_type, Numeric) and getattr(column_type, "asdecimal", True):
        return Decimal(str(value))
    return value


def _restore_database(db: Session, database: dict[str, list[dict[str, Any]]]) -> None:
    postgres = db.get_bind().dialect.name == "postgresql"
    if postgres:
        # A restore supplies explicit IDs. Keep normal table writers out until
        # those rows and their sequence high-water marks are consistent.
        preparer = db.get_bind().dialect.identifier_preparer
        table_names = ", ".join(preparer.format_table(table) for table in Base.metadata.sorted_tables)
        db.execute(text(f"LOCK TABLE {table_names} IN SHARE ROW EXCLUSIVE MODE"))

    for table in reversed(Base.metadata.sorted_tables):
        db.execute(table.delete())

    for table in Base.metadata.sorted_tables:
        rows = []
        column_names = {column.name for column in table.columns}
        for row in database[table.name]:
            if set(row) != column_names:
                raise HTTPException(status_code=400, detail=f"Backup table {table.name} has incompatible columns")
            rows.append({column.name: _coerce_value(column, row[column.name]) for column in table.columns})
        if rows:
            db.execute(table.insert(), rows)

        if postgres and rows:
            for column in table.primary_key.columns:
                # PostgreSQL supplies a safely quoted, schema-qualified name
                # only for columns backed by an owned sequence.
                sequence = db.execute(
                    text("SELECT pg_get_serial_sequence(:table_name, :column_name)"),
                    {"table_name": table.fullname, "column_name": column.name},
                ).scalar_one()
                if sequence is None:
                    continue
                maximum = db.execute(select(func.max(column))).scalar_one()
                last_value, is_called = db.execute(text(f"SELECT last_value, is_called FROM {sequence}")).one()
                if maximum > last_value or (maximum == last_value and not is_called):
                    db.execute(
                        text("SELECT setval(CAST(:sequence AS regclass), :maximum, true)"),
                        {"sequence": sequence, "maximum": maximum},
                    )


@contextmanager
def _restore_uploads(archive_bytes: bytes) -> Iterator[int]:
    # The uploads root may itself be a Docker volume mount. Stage and move only
    # its children, on that same filesystem, so the mount is never removed.
    UPLOADS_ROOT.mkdir(parents=True, exist_ok=True)
    temp_root = Path(mkdtemp(prefix=RESTORE_WORKSPACE_PREFIX, dir=UPLOADS_ROOT))
    staged = temp_root / "incoming"
    original = temp_root / "original"
    staged.mkdir()
    original.mkdir()

    restored = 0
    cleanup_safe = True
    try:
        with ZipFile(io.BytesIO(archive_bytes)) as archive:
            for info in archive.infolist():
                if info.is_dir() or not info.filename.startswith("uploads/"):
                    continue
                archive_path = _assert_safe_archive_path(info.filename)
                relative_parts = archive_path.parts[1:]
                if not relative_parts:
                    continue
                destination = (staged / Path(*relative_parts)).resolve()
                if not destination.is_relative_to(staged.resolve()):
                    raise HTTPException(status_code=400, detail=f"Unsafe archive path: {info.filename}")
                destination.parent.mkdir(parents=True, exist_ok=True)
                destination.write_bytes(archive.read(info.filename))
                restored += 1

        old_names = []
        new_names = []
        try:
            for path in list(UPLOADS_ROOT.iterdir()):
                if path == temp_root:
                    continue
                path.replace(original / path.name)
                old_names.append(path.name)
            for path in list(staged.iterdir()):
                path.replace(UPLOADS_ROOT / path.name)
                new_names.append(path.name)
            # Keep the original uploads available until the database commit
            # succeeds. On an exception, put the original children back.
            yield restored
        except BaseException:
            try:
                for name in new_names:
                    (UPLOADS_ROOT / name).replace(staged / name)
                for name in old_names:
                    (original / name).replace(UPLOADS_ROOT / name)
            except BaseException:
                cleanup_safe = False
                logger.error("Upload restore recovery failed; retained the staged and original files for recovery")
                raise
            raise
    finally:
        if cleanup_safe:
            try:
                shutil.rmtree(temp_root)
            except OSError:
                logger.warning("Could not clean temporary upload restore files")


def _tuya_status_out(db: Session) -> TuyaConfigOut:
    return TuyaConfigOut(**get_tuya_config_status(db))


def _tuya_overrides(body: TuyaConfigUpdate) -> dict[str, str | None]:
    overrides: dict[str, str | None] = {}
    data = body.model_dump(exclude_unset=True)
    field_to_key = {
        "device_id": TUYA_DEVICE_ID_KEY,
        "device_ip": TUYA_DEVICE_IP_KEY,
        "api_region": TUYA_API_REGION_KEY,
        "api_key": TUYA_API_KEY_KEY,
        "api_secret": TUYA_API_SECRET_KEY,
    }
    for field, key in field_to_key.items():
        if field not in data:
            continue
        value = data[field]
        if key in {TUYA_API_KEY_KEY, TUYA_API_SECRET_KEY} and value is None:
            continue
        overrides[key] = value
    return overrides


def _test_tuya_config(db: Session, body: TuyaConfigUpdate | None = None) -> TuyaConfigTestOut:
    overrides = _tuya_overrides(body) if body is not None else None
    config = resolve_tuya_config(db, overrides=overrides)
    if not config.cloud_configured:
        return TuyaConfigTestOut(ok=False, message="Tuya Cloud configuration is incomplete")
    try:
        cloud = make_cloud(config)
        result = cloud.getstatus(config.device_id)
    except Exception:
        return TuyaConfigTestOut(ok=False, message="Tuya Cloud connection failed")
    if result and result.get("success"):
        return TuyaConfigTestOut(ok=True, message="Tuya Cloud connection succeeded")
    return TuyaConfigTestOut(ok=False, message="Tuya Cloud returned an unsuccessful response")


@router.get("/tuya-config", response_model=TuyaConfigOut)
def get_tuya_config(db: Session = Depends(get_db)):
    return _tuya_status_out(db)


@router.put("/tuya-config", response_model=TuyaConfigMutationOut)
def update_tuya_config(body: TuyaConfigUpdate, db: Session = Depends(get_db)):
    upsert_tuya_config(
        db,
        device_id=body.device_id,
        device_ip=body.device_ip,
        api_key=body.api_key,
        api_secret=body.api_secret,
        api_region=body.api_region,
    )
    reloaded, message = reload_active_poller()
    return TuyaConfigMutationOut(config=_tuya_status_out(db), reloaded=reloaded, message=message)


@router.post("/tuya-config/test", response_model=TuyaConfigTestOut)
def test_tuya_config(body: TuyaConfigUpdate | None = None, db: Session = Depends(get_db)):
    return _test_tuya_config(db, body)


@router.post("/tuya-config/reload", response_model=TuyaConfigMutationOut)
def reload_tuya_config(db: Session = Depends(get_db)):
    reloaded, message = reload_active_poller()
    return TuyaConfigMutationOut(config=_tuya_status_out(db), reloaded=reloaded, message=message)


@router.get("/backup")
def create_backup(db: Session = Depends(get_db)):
    with BACKUP_RESTORE_LOCK:
        metadata = _metadata(db)
        database = _db_export(db)
        buffer = io.BytesIO()
        with ZipFile(buffer, "w", ZIP_DEFLATED) as archive:
            archive.writestr("metadata.json", json.dumps(metadata, indent=2, sort_keys=True))
            archive.writestr("database.json", json.dumps(database, indent=2, sort_keys=True))
            if UPLOADS_ROOT.exists():
                for file in sorted(path for path in UPLOADS_ROOT.rglob("*") if path.is_file()):
                    relative = file.relative_to(UPLOADS_ROOT)
                    if not relative.parts[0].startswith(RESTORE_WORKSPACE_PREFIX):
                        archive.write(file, f"uploads/{relative.as_posix()}")

    buffer.seek(0)
    filename = f"litterbox-backup-{_utc_now().strftime('%Y%m%d-%H%M%S')}.zip"
    return StreamingResponse(
        buffer,
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.post("/restore/validate")
def validate_restore_artifact(body: RestoreArtifactIn):
    metadata, database, upload_names = _read_archive(_decode_archive(body.archive_data))
    return {
        "valid": True,
        "metadata": metadata,
        "tables": {table_name: len(rows) for table_name, rows in database.items()},
        "uploads": len(upload_names),
    }


@router.post("/restore")
def restore_backup(body: RestoreRequestIn, db: Session = Depends(get_db)):
    if not body.confirm:
        raise HTTPException(status_code=400, detail="Restore confirmation is required")
    archive_bytes = _decode_archive(body.archive_data)
    metadata, database, upload_names = _read_archive(archive_bytes)
    with BACKUP_RESTORE_LOCK:
        if UPLOADS_ROOT.exists() and any(path.name.startswith(RESTORE_WORKSPACE_PREFIX) for path in UPLOADS_ROOT.iterdir()):
            raise HTTPException(status_code=409, detail="A previous restore retained recovery files; resolve that restore before starting another")
        try:
            _restore_database(db, database)
            with _restore_uploads(archive_bytes) as restored_uploads:
                db.commit()
        except BaseException:
            db.rollback()
            raise
    return {
        "restored": True,
        "metadata": metadata,
        "tables": {table_name: len(rows) for table_name, rows in database.items()},
        "uploads": restored_uploads,
        "expected_uploads": len(upload_names),
    }
