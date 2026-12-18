import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import Visits from './Visits'
import { ToastProvider } from '../components/Toast'
import { LanguageProvider } from '../i18n/LanguageContext'
import { LANGUAGE_STORAGE_KEY } from '../i18n/translations'
import * as client from '../api/client'

vi.mock('../api/client')
vi.mock('../components/VisitsList', () => ({
  default: ({ visits, onDelete, onEdit }) => (
    <ul>
      {visits.map(v => (
        <li key={v.id}>
          Visit {v.id}
          <button onClick={() => onEdit(v)}>Edit {v.id}</button>
          <button onClick={() => onDelete(v)}>Delete {v.id}</button>
        </li>
      ))}
    </ul>
  ),
}))

const PAGE_SIZE = 50

const mockVisits = [
  { id: 1, cat_id: 10, started_at: '2024-01-01T10:00:00Z', duration_seconds: 125, weight_kg: 4.2, weight_confidence: 'normal' },
  { id: 2, cat_id: null, started_at: '2024-01-01T11:00:00Z', duration_seconds: null, weight_kg: null, weight_confidence: 'normal' },
]
const mockCats = [{ id: 10, name: 'Mochi', reference_weight_kg: 4.1 }]
const mockSummaries = [
  {
    bucket: 'day',
    bucket_start: '2024-01-01T00:00:00+01:00',
    bucket_end: '2024-01-02T00:00:00+01:00',
    visit_count: 2,
    identified_visit_count: 1,
    unidentified_visit_count: 1,
    average_visits_per_day: 2,
    average_duration_seconds: 125,
    latest_visit_at: '2024-01-01T11:00:00Z',
    cats: [
      { cat_id: 10, cat_name: 'Mochi', visit_count: 1, average_duration_seconds: 125, average_weight_kg: 4.2, latest_visit_at: '2024-01-01T10:00:00Z' },
      { cat_id: null, cat_name: null, visit_count: 1, average_duration_seconds: null, average_weight_kg: null, latest_visit_at: '2024-01-01T11:00:00Z' },
    ],
  },
]

function makeLargePage() {
  return Array.from({ length: PAGE_SIZE + 1 }, (_, i) => ({
    id: i + 1,
    cat_id: 10,
    started_at: '2024-01-01T10:00:00Z',
    weight_kg: 4.2,
  }))
}

function makeLargeSummaryPage() {
  return Array.from({ length: PAGE_SIZE + 1 }, (_, i) => {
    const start = new Date(Date.UTC(2024, 0, i + 1, 0, 0, 0))
    const end = new Date(Date.UTC(2024, 0, i + 2, 0, 0, 0))
    return {
      ...mockSummaries[0],
      bucket_start: start.toISOString(),
      bucket_end: end.toISOString(),
    }
  })
}

function renderVisits() {
  return render(
    <ToastProvider>
      <Visits />
    </ToastProvider>
  )
}

function weightSummary({ bucket, catId, unidentified }) {
  const metrics = {
    day: { first: 4.2, second: 5.125, allFrequency: 4, selectedFrequency: 1 },
    week: { first: 4.25, second: 5.2, allFrequency: 1.25, selectedFrequency: 0.43 },
    month: { first: 4.35, second: 5.3, allFrequency: 0.75, selectedFrequency: 0.23 },
  }[bucket]
  const first = { ...mockSummaries[0].cats[0], average_weight_kg: metrics.first }
  const second = { ...first, cat_id: 20, cat_name: 'Luna', average_weight_kg: metrics.second }
  const missing = { ...first, cat_id: 30, cat_name: 'Milo', average_weight_kg: null }
  const unknown = { ...mockSummaries[0].cats[1], average_weight_kg: 9.9 }
  const cats = unidentified ? [unknown] : [first, second, missing, unknown].filter(cat => catId == null || cat.cat_id === catId)
  return [{
    ...mockSummaries[0],
    bucket,
    cats,
    visit_count: cats.length,
    average_visits_per_day: catId != null || unidentified ? metrics.selectedFrequency : metrics.allFrequency,
  }]
}

function renderWeightSummaries() {
  client.getCats.mockResolvedValue([...mockCats, { id: 20, name: 'Luna' }, { id: 30, name: 'Milo' }])
  client.getVisitSummary.mockImplementation(async params => weightSummary(params))
  return renderVisits()
}

function weightCell() {
  const table = within(screen.getByRole('table'))
  const index = table.getAllByRole('columnheader').findIndex(header => header.textContent === 'Average weight')
  expect(index).toBeGreaterThanOrEqual(0)
  return table.getAllByRole('cell')[index]
}

async function switchToDetails() {
  fireEvent.click(within(await screen.findByLabelText('Visit view modes')).getByRole('button', { name: 'Details' }))
  await waitFor(() => expect(client.getVisits).toHaveBeenCalled())
}

describe('Visits page', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers({ shouldAdvanceTime: true })
    client.getVisitSummary.mockResolvedValue(mockSummaries)
    client.getVisits.mockResolvedValue(mockVisits)
    client.getCats.mockResolvedValue(mockCats)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('loads daily summaries by default', async () => {
    renderVisits()

    await waitFor(() => expect(client.getVisitSummary).toHaveBeenCalledWith(
      expect.objectContaining({ bucket: 'day', offset: 0 })
    ))
    expect((await screen.findAllByText('Mochi: 1')).length).toBeGreaterThan(0)
    expect(screen.getAllByText('1 unidentified').length).toBeGreaterThan(0)
    expect(client.getVisits).not.toHaveBeenCalled()
  })

  it('shows separate daily cat weights in the table and cards, including missing weights', async () => {
    renderWeightSummaries()
    await screen.findByRole('columnheader', { name: 'Average weight' })
    const weights = within(weightCell())
    expect(weights.getByText('Mochi: 4200 g')).toBeInTheDocument()
    expect(weights.getByText('Luna: 5125 g')).toBeInTheDocument()
    expect(weights.getByText('Milo: —')).toBeInTheDocument()
    expect(screen.queryByText(/9900 g|2m 5s/)).not.toBeInTheDocument()
    expect(screen.queryByRole('columnheader', { name: 'Average' })).not.toBeInTheDocument()
    const cards = within(screen.getByLabelText('Visit summary list'))
    expect(cards.getByText('Average weight')).toBeInTheDocument()
    expect(cards.getByText('Mochi: 4200 g')).toBeInTheDocument()
    expect(cards.getByText('Luna: 5125 g')).toBeInTheDocument()
    expect(cards.getByText('Milo: —')).toBeInTheDocument()
  })

  it('keeps the same weight column for selected and unidentified cats', async () => {
    renderWeightSummaries()
    await screen.findByRole('columnheader', { name: 'Average weight' })
    const headers = () => within(screen.getByRole('table')).getAllByRole('columnheader').map(header => header.textContent)
    const initialHeaders = headers()
    fireEvent.click(await screen.findByRole('button', { name: 'Luna' }))
    await waitFor(() => expect(weightCell()).toHaveTextContent(/^5125 g$/))
    expect(headers()).toEqual(initialHeaders)
    expect(within(screen.getByLabelText('Visit summary list')).getByText('5125 g')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Milo' }))
    await waitFor(() => expect(weightCell()).toHaveTextContent(/^—$/))
    fireEvent.click(screen.getByRole('button', { name: 'Unidentified' }))
    await waitFor(() => expect(client.getVisitSummary).toHaveBeenLastCalledWith(expect.objectContaining({ unidentified: true })))
    expect(weightCell()).toHaveTextContent(/^—$/)
    expect(headers()).toEqual(initialHeaders)
    expect(screen.queryByText(/9900 g/)).not.toBeInTheDocument()
  })

  it.each([
    ['Per week', 'week', '4250 g', '5200 g', '1.25', '0.43'],
    ['Per month', 'month', '4350 g', '5300 g', '0.75', '0.23'],
  ])('shows frequency and weight in %s', async (label, bucket, firstWeight, secondWeight, frequency, selectedFrequency) => {
    renderWeightSummaries()
    fireEvent.click(await screen.findByRole('button', { name: label }))

    await waitFor(() => expect(client.getVisitSummary).toHaveBeenLastCalledWith(
      expect.objectContaining({ bucket, offset: 0 })
    ))
    expect(screen.getByRole('columnheader', { name: 'Average visits/day' })).toBeInTheDocument()
    const headers = () => within(screen.getByRole('table')).getAllByRole('columnheader').map(header => header.textContent)
    const initialHeaders = headers()
    await waitFor(() => expect(weightCell()).toHaveTextContent(`Mochi: ${firstWeight}`))
    expect(weightCell()).toHaveTextContent(`Luna: ${secondWeight}`)
    const cards = within(screen.getByLabelText('Visit summary list'))
    expect(cards.getByText('Average visits/day')).toBeInTheDocument()
    expect(cards.getByText(frequency)).toBeInTheDocument()
    expect(cards.getByText(`Luna: ${secondWeight}`)).toBeInTheDocument()
    expect(within(screen.getByRole('table')).getByText(frequency)).toBeInTheDocument()
    fireEvent.click(await screen.findByRole('button', { name: 'Luna' }))
    await waitFor(() => expect(weightCell()).toHaveTextContent(secondWeight))
    expect(headers()).toEqual(initialHeaders)
    expect(within(screen.getByRole('table')).getByText(selectedFrequency)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Unidentified' }))
    await waitFor(() => expect(weightCell()).toHaveTextContent(/^—$/))
    expect(headers()).toEqual(initialHeaders)
  })

  it('keeps headers but hides old metrics while periods change and ignores late responses', async () => {
    renderWeightSummaries()
    await screen.findByRole('columnheader', { name: 'Average weight' })
    expect(weightCell()).toHaveTextContent('Mochi: 4200 g')

    const weekly = Promise.withResolvers()
    const monthly = Promise.withResolvers()
    client.getVisitSummary.mockReturnValueOnce(weekly.promise).mockReturnValueOnce(monthly.promise)
    fireEvent.click(screen.getByRole('button', { name: 'Per week' }))
    expect(screen.getByRole('columnheader', { name: 'Average visits/day' })).toBeInTheDocument()
    expect(screen.getByText('Loading…')).toBeInTheDocument()
    expect(screen.queryByText('Mochi: 4200 g')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Per month' }))
    await act(async () => monthly.resolve(weightSummary({ bucket: 'month' })))
    expect(weightCell()).toHaveTextContent('Mochi: 4350 g')
    await act(async () => weekly.resolve(weightSummary({ bucket: 'week' })))
    expect(weightCell()).toHaveTextContent('Mochi: 4350 g')
    expect(screen.queryByText('Mochi: 4250 g')).not.toBeInTheDocument()
  })

  it('does not present a previous filter as current after a failed summary request', async () => {
    renderWeightSummaries()
    await screen.findByRole('columnheader', { name: 'Average weight' })
    const pending = Promise.withResolvers()
    client.getVisitSummary.mockReturnValueOnce(pending.promise)
    client.getApiErrorMessage.mockReturnValueOnce('Summary unavailable')
    fireEvent.click(await screen.findByRole('button', { name: 'Luna' }))
    expect(screen.getByText('Loading…')).toBeInTheDocument()
    expect(screen.queryByText('5125 g')).not.toBeInTheDocument()
    await act(async () => pending.reject(new Error('Summary unavailable')))
    expect(screen.getByText('Summary unavailable')).toBeInTheDocument()
    expect(screen.queryByText('5125 g')).not.toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: 'Average weight' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(weightCell()).toHaveTextContent(/^5125 g$/))
    expect(screen.queryByText('Summary unavailable')).not.toBeInTheDocument()
  })

  it('only shows summary rows from the requested page', async () => {
    client.getVisitSummary.mockResolvedValueOnce(makeLargeSummaryPage())
    renderVisits()
    const next = await screen.findByRole('button', { name: 'Next' })
    const pending = Promise.withResolvers()
    client.getVisitSummary.mockReturnValueOnce(pending.promise)
    fireEvent.click(next)
    expect(screen.getByText('Loading…')).toBeInTheDocument()
    expect(screen.queryByText('Mochi: 4200 g')).not.toBeInTheDocument()
    const secondPage = weightSummary({ bucket: 'day' })[0]
    secondPage.cats = [{ ...secondPage.cats[0], average_weight_kg: 4.75 }]
    await act(async () => pending.resolve([secondPage]))
    expect(weightCell()).toHaveTextContent('Mochi: 4750 g')
  })

  it('uses specific Dutch metric labels', async () => {
    window.localStorage.setItem(LANGUAGE_STORAGE_KEY, 'nl')
    try {
      render(<LanguageProvider><ToastProvider><Visits /></ToastProvider></LanguageProvider>)
      expect(await screen.findByRole('columnheader', { name: 'Gemiddeld gewicht' })).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Per week' }))
      expect(await screen.findByRole('columnheader', { name: 'Gemiddeld aantal bezoeken/dag' })).toBeInTheDocument()
      expect(screen.getByRole('columnheader', { name: 'Gemiddeld gewicht' })).toBeInTheDocument()
    } finally {
      window.localStorage.removeItem(LANGUAGE_STORAGE_KEY)
    }
  })

  it('preserves summary loading, empty, filtered-empty and retry states', async () => {
    client.getVisitSummary.mockResolvedValueOnce([]).mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error('Summary unavailable'))
    client.getApiErrorMessage.mockReturnValueOnce('Summary unavailable')
    renderVisits()

    expect(screen.getByText('Loading…')).toBeInTheDocument()
    expect(await screen.findByText('No visits recorded yet')).toBeInTheDocument()
    fireEvent.click(await screen.findByRole('button', { name: 'Mochi' }))
    expect(await screen.findByText('No visits match this filter')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Per week' }))
    expect(await screen.findByText('Summary unavailable')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByRole('columnheader', { name: 'Average weight' })).toBeInTheDocument()
    expect(screen.queryByText('Summary unavailable')).not.toBeInTheDocument()
  })

  it('opens summary details as a bounded details query', async () => {
    renderVisits()
    fireEvent.click(within(await screen.findByRole('table')).getByRole('button', { name: 'Details' }))

    await waitFor(() => expect(client.getVisits).toHaveBeenCalledWith(
      expect.objectContaining({
        fromDate: expect.any(Date),
        toDate: expect.any(Date),
        offset: 0,
      })
    ))
  })

  it('loads and displays visits in details mode', async () => {
    renderVisits()
    await switchToDetails()
    await waitFor(() => expect(screen.getByText('Visit 1')).toBeInTheDocument())
    expect(screen.getByText('Visit 2')).toBeInTheDocument()
  })

  it('edits visit fields from the correction modal', async () => {
    const updatedVisit = { ...mockVisits[0], weight_kg: 4.25, weight_confidence: 'ignored' }
    client.updateVisit.mockResolvedValue(updatedVisit)
    renderVisits()
    await switchToDetails()
    await waitFor(() => screen.getByText('Edit 1'))

    fireEvent.click(screen.getByText('Edit 1'))
    await waitFor(() => screen.getByText('Edit visit'))
    fireEvent.change(screen.getByLabelText('Weight (g)'), { target: { value: '4250' } })
    fireEvent.change(screen.getByLabelText('Confidence'), { target: { value: 'ignored' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save visit' }))

    await waitFor(() => expect(client.updateVisit).toHaveBeenCalledWith(1, expect.objectContaining({
      cat_id: 10,
      duration_seconds: 125,
      weight_kg: 4.25,
      weight_confidence: 'ignored',
    })))
  })

  describe('handleDelete', () => {
    it('removes the visit from the list on success', async () => {
      client.deleteVisit.mockResolvedValue()
      renderVisits()
      await switchToDetails()
      await waitFor(() => screen.getByText('Delete 1'))

      fireEvent.click(screen.getByText('Delete 1'))
      fireEvent.click(await screen.findByRole('button', { name: 'Delete visit' }))
      await waitFor(() => expect(screen.queryByText('Visit 1')).toBeNull())
      expect(screen.getByText('Visit 2')).toBeInTheDocument()
    })

    it('shows an error toast when delete fails', async () => {
      client.deleteVisit.mockRejectedValue(new Error('Network error'))
      renderVisits()
      await switchToDetails()
      await waitFor(() => screen.getByText('Delete 1'))

      fireEvent.click(screen.getByText('Delete 1'))
      fireEvent.click(await screen.findByRole('button', { name: 'Delete visit' }))
      await waitFor(() =>
        expect(screen.getByRole('alert')).toHaveTextContent('Failed to delete visit')
      )
      expect(screen.getByText('Visit 1')).toBeInTheDocument()
    })
  })

  describe('pagination', () => {
    it('hides pagination controls when there is only one summary page', async () => {
      renderVisits()
      await waitFor(() => expect(screen.getAllByText('Mochi: 1').length).toBeGreaterThan(0))

      expect(screen.queryByText('Previous')).toBeNull()
      expect(screen.queryByText('Next')).toBeNull()
    })

    it('shows Next button when there are more summary pages', async () => {
      client.getVisitSummary.mockResolvedValue(makeLargeSummaryPage())
      renderVisits()

      await waitFor(() => screen.getByText('Next'))
      expect(screen.queryByText('Previous')).toBeInTheDocument()
    })

    it('advances to the next details page when Next is clicked', async () => {
      const page2Visits = [{ id: 99, cat_id: 10, started_at: '2024-01-02T10:00:00Z', weight_kg: 4.3 }]
      client.getVisits
        .mockResolvedValueOnce(makeLargePage())
        .mockResolvedValueOnce(page2Visits)
      renderVisits()
      await switchToDetails()

      await waitFor(() => screen.getByText('Next'))
      fireEvent.click(screen.getByText('Next'))

      await waitFor(() => expect(client.getVisits).toHaveBeenCalledWith(
        expect.objectContaining({ offset: PAGE_SIZE })
      ))
    })

    it('resets to page 1 when the cat filter changes in details mode', async () => {
      client.getVisits
        .mockResolvedValueOnce(makeLargePage())
        .mockResolvedValueOnce(makeLargePage())
        .mockResolvedValueOnce(mockVisits)
      renderVisits()
      await switchToDetails()

      await waitFor(() => screen.getByText('Next'))
      fireEvent.click(screen.getByText('Next'))
      await waitFor(() =>
        screen.getByText((_, element) =>
          element?.textContent?.startsWith('Page 2 ·')
        )
      )

      fireEvent.click(screen.getAllByText('Mochi')[0])
      await waitFor(() => expect(client.getVisits).toHaveBeenCalledWith(
        expect.objectContaining({ offset: 0, catId: 10 })
      ))
    })

    it('passes unidentified=true when Unidentified filter is selected in summary mode', async () => {
      renderVisits()
      await waitFor(() => expect(screen.getAllByText('Mochi: 1').length).toBeGreaterThan(0))

      fireEvent.click(screen.getByText('Unidentified'))
      await waitFor(() => expect(client.getVisitSummary).toHaveBeenCalledWith(
        expect.objectContaining({ unidentified: true, offset: 0 })
      ))
    })

    it('passes catId when a cat filter is selected in summary mode', async () => {
      renderVisits()
      await waitFor(() => expect(screen.getAllByText('Mochi: 1').length).toBeGreaterThan(0))

      fireEvent.click(screen.getAllByText('Mochi')[0])
      await waitFor(() => expect(client.getVisitSummary).toHaveBeenCalledWith(
        expect.objectContaining({ catId: 10, offset: 0 })
      ))
    })
  })
})
