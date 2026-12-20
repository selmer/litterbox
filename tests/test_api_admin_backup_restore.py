import base64
import io
import zipfile
from datetime import date, datetime, timezone
from pathlib import Path

import pytest

from app.models import AppSetting, Cat, CatEvent, DeviceSnapshot, SettingsHistory, Visit, VisitDiagnostic


@pytest.fixture(autouse=True)
def isolated_uploads(tmp_path, monkeypatch):
    monkeypatch.setattr("app.routers.admin.UPLOADS_ROOT", tmp_path / "uploads")


def test_retained_restore_workspace_is_not_served_as_upload(client, tmp_path, monkeypatch):
    uploads = tmp_path / "uploads"
    workspace = uploads / ".litterbox-restore-retained" / "original"
    workspace.mkdir(parents=True)
    (workspace / "photo.png").write_bytes(b"recoverable photo")
    (uploads / "photo.png").write_bytes(b"visible photo")
    monkeypatch.setattr("app.main.UPLOADS_DIR", uploads)

    assert client.get("/uploads/photo.png").content == b"visible photo"
    assert client.get("/uploads/.litterbox-restore-retained/original/photo.png").status_code == 404


def _backup_to_base64(response):
    return base64.b64encode(response.content).decode("ascii")


def test_backup_contains_database_and_uploads(client, db_session, tmp_path, monkeypatch):
    uploads_root = tmp_path / "uploads"
    cat_photo_dir = uploads_root / "cat_photos"
    cat_photo_dir.mkdir(parents=True)
    photo = cat_photo_dir / "1.png"
    photo.write_bytes(b"\x89PNG\r\n\x1a\nphoto")

    monkeypatch.setattr("app.routers.admin.UPLOADS_ROOT", uploads_root)

    cat = Cat(name="Plurk", reference_weight_kg=3.8, photo_path="cat_photos/1.png")
    db_session.add(cat)
    db_session.commit()

    response = client.get("/admin/backup")

    assert response.status_code == 200
    assert response.headers["content-type"] == "application/zip"
    with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
        names = set(archive.namelist())
        assert {"metadata.json", "database.json", "uploads/cat_photos/1.png"} <= names
        database = archive.read("database.json").decode("utf-8")
        assert "Plurk" in database
        assert archive.read("uploads/cat_photos/1.png") == b"\x89PNG\r\n\x1a\nphoto"


def test_restore_recreates_database_and_uploads(client, db_session, tmp_path, monkeypatch):
    uploads_root = tmp_path / "uploads"
    uploads_root.mkdir()
    original_uploads_inode = uploads_root.stat().st_ino
    monkeypatch.setattr("app.routers.admin.UPLOADS_ROOT", uploads_root)

    cat = Cat(name="Plurk", reference_weight_kg=3.8, photo_path="cat_photos/1.png")
    db_session.add(cat)
    db_session.commit()
    visit = Visit(
        cat_id=cat.id,
        identified_by="auto",
        started_at=datetime(2026, 5, 18, 8, 0, tzinfo=timezone.utc),
        ended_at=datetime(2026, 5, 18, 8, 2, tzinfo=timezone.utc),
        duration_seconds=120,
        weight_kg=3.81,
    )
    db_session.add(visit)
    db_session.commit()
    db_session.add_all([
        CatEvent(cat_id=cat.id, event_type="vet", occurred_at=date(2026, 5, 1), title="Checkup"),
        VisitDiagnostic(visit_id=visit.id, event_type="matched", payload={"ok": True}),
        DeviceSnapshot(raw_dps={"1": "ready"}),
        SettingsHistory(dp="cleaning_interval", value="4"),
    ])
    (uploads_root / "cat_photos").mkdir()
    (uploads_root / "cat_photos" / "1.png").write_bytes(b"photo")
    db_session.commit()

    backup = _backup_to_base64(client.get("/admin/backup"))

    db_session.query(VisitDiagnostic).delete()
    db_session.query(Visit).delete()
    db_session.query(CatEvent).delete()
    db_session.query(Cat).delete()
    db_session.query(DeviceSnapshot).delete()
    db_session.query(SettingsHistory).delete()
    db_session.commit()
    (uploads_root / "cat_photos" / "1.png").unlink()
    (uploads_root / "obsolete.png").write_bytes(b"old photo")

    validate_response = client.post("/admin/restore/validate", json={"archive_data": backup})
    assert validate_response.status_code == 200
    assert validate_response.json()["tables"]["cats"] == 1
    assert validate_response.json()["uploads"] == 1

    restore_response = client.post("/admin/restore", json={"archive_data": backup, "confirm": True})
    assert restore_response.status_code == 200
    assert restore_response.json()["restored"] is True
    assert db_session.query(Cat).filter_by(name="Plurk").count() == 1
    assert db_session.query(Visit).count() == 1
    assert db_session.query(CatEvent).count() == 1
    assert db_session.query(VisitDiagnostic).count() == 1
    assert db_session.query(DeviceSnapshot).count() == 1
    assert db_session.query(SettingsHistory).count() == 1
    assert (uploads_root / "cat_photos" / "1.png").read_bytes() == b"photo"
    assert not (uploads_root / "obsolete.png").exists()
    assert uploads_root.stat().st_ino == original_uploads_inode


def test_restore_rolls_back_database_and_uploads_when_file_staging_fails(client, db_session, tmp_path, monkeypatch):
    uploads_root = tmp_path / "uploads"
    uploads_root.mkdir()
    monkeypatch.setattr("app.routers.admin.UPLOADS_ROOT", uploads_root)
    photo = uploads_root / "cat.png"
    photo.write_bytes(b"archived")
    db_session.add(Cat(name="Archived cat", photo_path="cat.png"))
    db_session.commit()
    backup = _backup_to_base64(client.get("/admin/backup"))

    db_session.query(Cat).update({Cat.name: "Current cat"})
    db_session.commit()
    photo.write_bytes(b"current")

    def fail_write(_path, _data):
        raise OSError("synthetic upload staging failure")

    monkeypatch.setattr(Path, "write_bytes", fail_write)
    with pytest.raises(OSError, match="synthetic upload staging failure"):
        client.post("/admin/restore", json={"archive_data": backup, "confirm": True})

    db_session.expire_all()
    assert db_session.query(Cat).one().name == "Current cat"
    assert photo.read_bytes() == b"current"
    assert list(uploads_root.iterdir()) == [photo]


def test_restore_keeps_original_uploads_when_database_commit_fails(client, db_session, tmp_path, monkeypatch):
    uploads_root = tmp_path / "uploads"
    uploads_root.mkdir()
    monkeypatch.setattr("app.routers.admin.UPLOADS_ROOT", uploads_root)
    photo = uploads_root / "cat.png"
    photo.write_bytes(b"archived")
    db_session.add(Cat(name="Archived cat", photo_path="cat.png"))
    db_session.commit()
    backup = _backup_to_base64(client.get("/admin/backup"))

    db_session.query(Cat).update({Cat.name: "Current cat"})
    db_session.commit()
    photo.write_bytes(b"current")

    def fail_commit():
        raise RuntimeError("synthetic commit failure")

    monkeypatch.setattr(db_session, "commit", fail_commit)
    with pytest.raises(RuntimeError, match="synthetic commit failure"):
        client.post("/admin/restore", json={"archive_data": backup, "confirm": True})

    db_session.expire_all()
    assert db_session.query(Cat).one().name == "Current cat"
    assert photo.read_bytes() == b"current"
    assert list(uploads_root.iterdir()) == [photo]


def test_retained_restore_workspace_is_not_exported_and_blocks_another_restore(client, db_session, tmp_path):
    uploads_root = tmp_path / "uploads"
    recovery = uploads_root / ".litterbox-restore-retained" / "original"
    recovery.mkdir(parents=True)
    evidence = recovery / "old.png"
    evidence.write_bytes(b"retained recovery evidence")
    photo = uploads_root / "current.png"
    photo.write_bytes(b"current photo")
    db_session.add(Cat(name="Archived cat", photo_path="current.png"))
    db_session.commit()

    backup = client.get("/admin/backup")
    assert backup.status_code == 200
    with zipfile.ZipFile(io.BytesIO(backup.content)) as archive:
        assert "uploads/current.png" in archive.namelist()
        assert not any(".litterbox-restore-" in name for name in archive.namelist())

    db_session.query(Cat).update({Cat.name: "Current cat"})
    db_session.commit()
    restore = client.post("/admin/restore", json={"archive_data": _backup_to_base64(backup), "confirm": True})
    assert restore.status_code == 409
    assert "previous restore retained recovery files" in restore.json()["detail"]
    assert db_session.query(Cat).one().name == "Current cat"
    assert photo.read_bytes() == b"current photo"
    assert evidence.read_bytes() == b"retained recovery evidence"


@pytest.mark.parametrize("reserved_path", [
    "uploads/.litterbox-restore-injected",
    "uploads/.litterbox-restore-injected/",
    "uploads/.litterbox-restore-injected/original/photo.png",
])
def test_restore_rejects_reserved_workspace_path(client, db_session, tmp_path, reserved_path):
    uploads_root = tmp_path / "uploads"
    uploads_root.mkdir()
    db_session.add(Cat(name="Archived cat"))
    db_session.commit()
    backup = client.get("/admin/backup")
    modified = io.BytesIO(backup.content)
    with zipfile.ZipFile(modified, "a") as archive:
        archive.writestr(reserved_path, b"")
    encoded = base64.b64encode(modified.getvalue()).decode("ascii")

    db_session.query(Cat).update({Cat.name: "Current cat"})
    db_session.commit()
    validation = client.post("/admin/restore/validate", json={"archive_data": encoded})
    assert validation.status_code == 400
    assert "reserved restore workspace path" in validation.json()["detail"]
    restore = client.post("/admin/restore", json={"archive_data": encoded, "confirm": True})
    assert restore.status_code == 400
    assert db_session.query(Cat).one().name == "Current cat"
    assert not list(uploads_root.iterdir())


def test_backup_excludes_secret_app_settings(client, db_session):
    db_session.add_all([
        AppSetting(key="tuya.device_id", value="device-1", is_secret=False),
        AppSetting(key="tuya.api_key", value="secret-key", is_secret=True),
    ])
    db_session.commit()

    response = client.get("/admin/backup")

    assert response.status_code == 200
    with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
        metadata = archive.read("metadata.json").decode("utf-8")
        database = archive.read("database.json").decode("utf-8")
        assert "app_settings" in database
        assert "device-1" in database
        assert "secret-key" not in database
        assert "secrets_excluded" in metadata


def test_restore_imports_only_non_secret_app_settings_from_backup(client, db_session):
    db_session.add(AppSetting(key="tuya.api_key", value="current-secret", is_secret=True))
    db_session.commit()

    backup = _backup_to_base64(client.get("/admin/backup"))

    restore_response = client.post("/admin/restore", json={"archive_data": backup, "confirm": True})

    assert restore_response.status_code == 200
    assert db_session.get(AppSetting, "tuya.api_key") is None


def test_restore_requires_confirmation(client):
    backup = _backup_to_base64(client.get("/admin/backup"))

    response = client.post("/admin/restore", json={"archive_data": backup, "confirm": False})

    assert response.status_code == 400
    assert response.json()["detail"] == "Restore confirmation is required"


def test_restore_rejects_path_traversal_archive(client):
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr("metadata.json", '{"format_version": 1, "app": "litterbox"}')
        archive.writestr("database.json", "{}")
        archive.writestr("../escape.txt", "nope")
    archive_data = base64.b64encode(buffer.getvalue()).decode("ascii")

    response = client.post("/admin/restore/validate", json={"archive_data": archive_data})

    assert response.status_code == 400
    assert "Unsafe archive path" in response.json()["detail"]
