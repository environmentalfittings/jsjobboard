import { useEffect, useMemo, useRef, useState } from 'react'
import { emptyCostDoc, loadFormCosts, RATE_LABELS, saveFormCosts, type RfqCostDoc } from '../../lib/rfqCosts'
import { calculateEstimate, laborBalance, priceEstimate, splitByValve, type Rates, type Trip } from '../../lib/rfqEstimate'
import { emptyEstimate, emptyTrip, shopOnlyJob, syncEstimateDraft, workDayCount } from '../../lib/rfqForm'
import { createSaveLane, nonNegativeError } from '../../lib/rfqSave'
import type { RfqPayload, RfqTrip } from '../../lib/salesForms'
import { loadLaborStandards, loadRfqSettings, settingNumber, type LaborStandard, type RfqSetting } from '../../lib/rfqSettings'
import { Field, Seg } from './rfqUi'

const HOUR_FIELDS = [
  ['disassemble', 'Disassemble', 'disassemble'],
  ['machine', 'Machining', 'machine'],
  ['shopRepair', 'Shop repair', 'shop_repair'],
  ['fieldRepair', 'Field repair', 'field_repair'],
  ['assemble', 'Assemble', 'assemble'],
  ['actuator', 'I&C / Actuator', 'actuator'],
] as const

function num(value: string): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

function toTrip(trip: RfqTrip): Trip {
  const days = Math.min(28, Math.max(0, Math.round(num(trip.days))))
  const dayOverrides: Trip['dayOverrides'] = {}
  for (let index = 0; index < days; index += 1) {
    const flag = trip.dayFlags[index] ?? ''
    const adjust = num(trip.dayAdjust[index] ?? '')
    if (flag || adjust) dayOverrides[index] = { flag, adjust }
  }
  return {
    startDate: trip.startDate,
    crew: num(trip.crew),
    hoursPerDay: num(trip.hoursPerDay),
    days,
    supervisors: num(trip.supervisors),
    standbyDays: num(trip.standbyDays),
    dayOverrides,
  }
}

function ratesFromSettings(rows: RfqSetting[]): Rates {
  const rates: Rates = {}
  for (const key of ['tech_reg', 'tech_ot', 'tech_dt', 'super_reg', 'super_ot', 'super_dt', 'shop_mechanic', 'shop_machinist', 'runner', 'mile', 'hotel', 'per_diem'] as const) {
    rates[key] = settingNumber(rows, key)
  }
  return rates
}

function flightAmount(trips: RfqTrip[], settings: RfqSetting[], saved: RfqCostDoc['flightRates'] | null): { amount: number; missing: string | null } {
  let amount = 0
  for (const trip of trips) {
    const hours = num(trip.flightHours)
    if (hours <= 0) continue
    const band = hours <= 4 ? 'flight_1' : hours <= 6 ? 'flight_2' : hours <= 8 ? 'flight_3' : 'flight_4'
    const rate = saved ? (saved[band] ?? null) : settingNumber(settings, band)
    if (rate == null) return { amount: 0, missing: band }
    amount += rate * num(trip.crew) * 2
  }
  return { amount, missing: null }
}

export function RfqEstimateSection({
  payload, setPayload, formId, canReadCosts, actorName, disabled, status,
}: {
  payload: RfqPayload
  setPayload: (next: RfqPayload | ((current: RfqPayload) => RfqPayload)) => void
  formId: number | null
  canReadCosts: boolean
  actorName: string
  disabled: boolean
  status: string
}) {
  const [standards, setStandards] = useState<LaborStandard[]>([])
  const [settings, setSettings] = useState<RfqSetting[]>([])
  const [costs, setCosts] = useState<RfqCostDoc | null>(null)
  const [costsReady, setCostsReady] = useState(false)
  const [costsError, setCostsError] = useState<string | null>(null)
  const [moneyHidden, setMoneyHidden] = useState(!canReadCosts)
  const moneyLane = useRef(createSaveLane())
  const moneyTimer = useRef<number | null>(null)
  const [open, setOpen] = useState(0)
  const [showLines, setShowLines] = useState(false)

  useEffect(() => {
    void loadLaborStandards().then((result) => setStandards(result.rows))
    if (canReadCosts) void loadRfqSettings().then((result) => setSettings(result.rows))
  }, [canReadCosts])

  useEffect(() => {
    if (!formId || !canReadCosts) return
    void loadFormCosts(formId).then((result) => {
      setMoneyHidden(result.hidden)
      if (result.hidden) return
      if (result.error) {
        setCostsError(result.error)
        return
      }
      if (result.doc) setCosts(result.doc)
      setCostsReady(true)
    })
  }, [formId, canReadCosts])

  useEffect(() => {
    setPayload((current) => syncEstimateDraft(current, standards))
  }, [setPayload, standards, payload.jobType, payload.firstDay, payload.hoursToSite, payload.milesToSite, payload.valves])

  const estimate = payload.estimate ?? emptyEstimate()
  const liveRates = ratesFromSettings(settings)
  const frozen = Boolean(costs?.frozen) && status !== 'draft'
  const rates = frozen && costs ? costs.rates : liveRates
  const marginPercent = frozen && costs?.partsMargin != null ? costs.partsMargin : (settingNumber(settings, 'parts_margin') ?? 25)
  const priced = useMemo(() => {
    const input = {
      trips: estimate.trips.map(toTrip),
      hoursToSite: num(estimate.hoursToSite),
      milesToSite: num(estimate.milesToSite),
      runners: num(estimate.runners),
      trainingHoursPerTech: num(estimate.trainingHoursPerTech),
      mobileShop: estimate.mobileShop === 'yes',
      siteShopAvailable: payload.machining === 'Site Shop Available',
      partsMargin: marginPercent / 100,
      valves: estimate.valves.map((row) => ({
        hours: {
          disassemble: num(row.hours.disassemble),
          machine: num(row.hours.machine),
          shopRepair: num(row.hours.shopRepair),
          fieldRepair: num(row.hours.fieldRepair),
          assemble: num(row.hours.assemble),
          actuator: num(row.hours.actuator),
        },
        partsCost: num(costs?.partsCost[row.lineId] ?? ''),
      })),
    }
    const result = calculateEstimate(input)
    const price = priceEstimate(result, rates, num(costs?.otherCharges ?? ''))
    const flights = flightAmount(estimate.trips, settings, frozen ? (costs?.flightRates ?? {}) : null)
    const suggested = price.suggestedTotal == null || flights.missing ? null : Math.round(price.suggestedTotal + flights.amount)
    return { result, price, flights, suggested }
  }, [estimate, rates, costs, settings, payload.machining, marginPercent])

  const moneyLocked = disabled || !costsReady || Boolean(costsError)
  const ratesChanged = Boolean(frozen && costs && (JSON.stringify(costs.rates) !== JSON.stringify(liveRates) || JSON.stringify(costs.flightRates) !== JSON.stringify(flightRatesFrom(settings)) || costs.partsMargin !== (settingNumber(settings, 'parts_margin') ?? 25)))
  const available = workDayCount(payload.firstDay, payload.lastDay)
  const tripDays = estimate.trips.reduce((sum, trip) => sum + num(trip.days), 0)
  const quote = costs?.priceLocked ? num(costs.priceToQuote) : priced.suggested
  const split = quote == null ? null : splitByValve(priced.result, quote)

  function patchEstimate(patch: Partial<typeof estimate>) {
    setPayload((current) => ({ ...current, estimate: { ...(current.estimate ?? emptyEstimate()), ...patch } }))
  }
  function patchTrip(index: number, patch: Partial<RfqTrip>) {
    patchEstimate({ trips: estimate.trips.map((trip, tripIndex) => tripIndex === index ? { ...trip, ...patch } : trip), tripsTouched: true })
  }

  function flightRatesFrom(rows: RfqSetting[]): RfqCostDoc['flightRates'] {
    const saved: RfqCostDoc['flightRates'] = {}
    for (const key of ['flight_1', 'flight_2', 'flight_3', 'flight_4'] as const) saved[key] = settingNumber(rows, key)
    return saved
  }

  function snapshotCosts(base: RfqCostDoc | null): RfqCostDoc {
    return {
      ...(base ?? emptyCostDoc()),
      rates: { ...liveRates },
      flightRates: flightRatesFrom(settings),
      partsMargin: settingNumber(settings, 'parts_margin') ?? 25,
      rateStamp: new Date().toISOString(),
      frozen: true,
    }
  }

  function queueMoney(next: RfqCostDoc) {
    if (!costsReady || costsError) return
    setCosts(next)
    const bad = [next.otherCharges, next.priceToQuote, ...Object.values(next.partsCost ?? {})].some((value) => nonNegativeError(String(value ?? '')))
    if (bad) return
    if (moneyTimer.current) window.clearTimeout(moneyTimer.current)
    moneyTimer.current = window.setTimeout(() => {
      if (!formId) return
      void moneyLane.current(async () => {
        const error = await saveFormCosts(formId, next, actorName)
        if (error) setCostsError(error)
      })
    }, 800)
  }

  useEffect(() => {
    if (!formId || !canReadCosts || !costsReady || costsError || status === 'draft' || costs?.frozen) return
    if (settings.length === 0) return
    const doc = snapshotCosts(costs)
    setCosts(doc)
    void moneyLane.current(async () => {
      const error = await saveFormCosts(formId, doc, actorName)
      if (error) setCostsError(error)
    })
    // Freeze once when a submitted RFQ first has its costs loaded.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [formId, canReadCosts, costsReady, status, settings.length])

  const crew = priced.price.lines.filter((line) => line.key.startsWith('tech_') || line.key.startsWith('super_')).reduce((sum, line) => sum + line.amount, 0)
  const shop = priced.price.lines.filter((line) => line.key.startsWith('shop_')).reduce((sum, line) => sum + line.amount, 0)
  const travel = priced.price.lines.filter((line) => ['runner', 'mile', 'hotel', 'per_diem'].includes(line.key)).reduce((sum, line) => sum + line.amount, 0) + priced.flights.amount

  return (
    <div className="layout">
      <div className="main">
        {costsError ? <p className="banner bad">Saved costs did not load. {costsError}</p> : null}
        {canReadCosts && ratesChanged ? (
          <p className="banner">Rates have changed. <button type="button" className="btn" onClick={() => queueMoney(snapshotCosts(costs))}>Update rates</button></p>
        ) : null}
        <section className="card">
          <h2>Job</h2>
          <div className="grid">
            <Field id="rfq-jsQuote" label="JS quote #" value={estimate.jsQuote} disabled={disabled} need={false} onChange={(value) => patchEstimate({ jsQuote: value })} />
            <Field id="rfq-fieldWo" label="Field WO #" value={estimate.fieldWo} disabled={disabled} need={false} onChange={(value) => patchEstimate({ fieldWo: value })} />
            <Field id="rfq-hoursToSite" label="Hours to site" error={nonNegativeError(estimate.hoursToSite)} value={estimate.hoursToSite} disabled={disabled} onChange={(value) => patchEstimate({ hoursToSite: value, hoursToSiteTouched: true })} />
            <Field id="rfq-milesToSite" label="Miles to site" error={nonNegativeError(estimate.milesToSite)} value={estimate.milesToSite} disabled={disabled} onChange={(value) => patchEstimate({ milesToSite: value, milesToSiteTouched: true })} />
            <Field id="rfq-runners" label="Runners (round trips)" error={nonNegativeError(estimate.runners)} value={estimate.runners} disabled={disabled} need={false} onChange={(value) => patchEstimate({ runners: value })} />
            <Field id="rfq-training" label="Training hours per tech" error={nonNegativeError(estimate.trainingHoursPerTech)} value={estimate.trainingHoursPerTech} disabled={disabled} need={false} onChange={(value) => patchEstimate({ trainingHoursPerTech: value })} />
            <Field id="rfq-partsOrder" label="Existing parts order" value={estimate.existingPartsOrder} disabled={disabled} need={false} onChange={(value) => patchEstimate({ existingPartsOrder: value })} />
            <Seg name="mobile" label="Mobile shop" value={estimate.mobileShop} options={['yes', 'no']} disabled={disabled} onChange={(value) => patchEstimate({ mobileShop: value as 'yes' | 'no' })} />
          </div>
          <Field id="rfq-coord" label="Service coordinator notes" value={estimate.coordinatorNotes} textarea disabled={disabled} need={false} onChange={(value) => patchEstimate({ coordinatorNotes: value })} />
          {available != null ? <p className="mut">Available work days: {available}.{tripDays > available ? ` Trips need ${tripDays}.` : ''}</p> : null}
        </section>
        <section className="card">
          <div className="spread">
            <h2>Trips</h2>
            <button type="button" className="btn" disabled={disabled || estimate.trips.length >= 9} onClick={() => patchEstimate({ trips: [...estimate.trips, emptyTrip()], tripsTouched: true })}>Add a trip</button>
          </div>
          {shopOnlyJob(payload.jobType) && estimate.trips.length === 0 ? <p className="mut">Shop jobs start with no trips.</p> : null}
          {estimate.trips.map((trip, index) => (
            <div key={trip.id} className={`o${open === index ? ' open' : ''}`}>
              <button type="button" className="head" onClick={() => setOpen(open === index ? -1 : index)}>
                <strong>Trip {index + 1}</strong>
                <span className="mut">{trip.startDate || 'No date'} · crew {trip.crew} · {priced.result.tripHours[index] ?? 0} hours</span>
              </button>
              {open === index ? (
                <div className="body">
                  <div className="grid">
                    <Field id={`trip-${index}-start`} label="Start date" type="date" value={trip.startDate} disabled={disabled} onChange={(value) => patchTrip(index, { startDate: value })} />
                    <Field id={`trip-${index}-crew`} label="Crew" error={nonNegativeError(trip.crew)} value={trip.crew} disabled={disabled} onChange={(value) => patchTrip(index, { crew: value })} />
                    <Field id={`trip-${index}-hours`} label="Hours per day" error={nonNegativeError(trip.hoursPerDay)} value={trip.hoursPerDay} disabled={disabled} onChange={(value) => patchTrip(index, { hoursPerDay: value })} />
                    <Field id={`trip-${index}-days`} label="Days" error={nonNegativeError(trip.days)} value={trip.days} disabled={disabled} onChange={(value) => patchTrip(index, { days: value })} />
                    <Field id={`trip-${index}-super`} label="Supervisors" error={nonNegativeError(trip.supervisors)} value={trip.supervisors} disabled={disabled} onChange={(value) => patchTrip(index, { supervisors: value })} />
                    <Field id={`trip-${index}-stand`} label="Standby days" error={nonNegativeError(trip.standbyDays)} value={trip.standbyDays} disabled={disabled} need={false} onChange={(value) => patchTrip(index, { standbyDays: value })} />
                    <Field id={`trip-${index}-flight`} label="Flight hours" error={nonNegativeError(trip.flightHours)} value={trip.flightHours} disabled={disabled} need={false} onChange={(value) => patchTrip(index, { flightHours: value })} />
                  </div>
                  <div className="grp">
                    <h3>Days</h3>
                    {Array.from({ length: Math.min(28, Math.max(0, Math.round(num(trip.days)))) }, (_, day) => {
                      const date = trip.startDate ? new Date(`${trip.startDate}T12:00:00`) : null
                      if (date) date.setDate(date.getDate() + day)
                      return (
                        <div key={day} className="grid">
                          <p className="big">{date ? date.toLocaleDateString() : `Day ${day + 1}`}</p>
                          <Seg name={`day-${index}-${day}`} label="Mark" need={false} value={trip.dayFlags[day] ?? ''} options={['', 'OT', 'HOL']} disabled={disabled} onChange={(value) => {
                            const dayFlags = [...trip.dayFlags]
                            dayFlags[day] = value as '' | 'OT' | 'HOL'
                            patchTrip(index, { dayFlags })
                          }} />
                          <Field id={`adj-${index}-${day}`} label="Hours adjustment" need={false} value={trip.dayAdjust[day] ?? ''} disabled={disabled} onChange={(value) => {
                            const dayAdjust = [...trip.dayAdjust]
                            dayAdjust[day] = value
                            patchTrip(index, { dayAdjust })
                          }} />
                        </div>
                      )
                    })}
                  </div>
                  <button type="button" className="btn danger" disabled={disabled} onClick={() => patchEstimate({ trips: estimate.trips.filter((_, tripIndex) => tripIndex !== index), tripsTouched: true })}>Remove</button>
                </div>
              ) : null}
            </div>
          ))}
        </section>
        <section className="card">
          <h2>Hours by valve</h2>
          {estimate.valves.map((row, index) => {
            const line = payload.valves.find((item) => item.id === row.lineId)
            const standard = standards.find((item) => item.labor_key === row.estimateAs)
            const total = HOUR_FIELDS.reduce((sum, [field]) => sum + num(row.hours[field]), 0)
            return (
              <div key={row.lineId} className="grp">
                <h3>{line?.plantId || `Valve ${index + 1}`}</h3>
                <Field id={`as-${row.lineId}`} label="Estimate as" need={false} value={row.estimateAs} options={['', ...standards.map((item) => item.labor_key)]} disabled={disabled} onChange={(value) => {
                  const standard = standards.find((item) => item.labor_key === value)
                  const valves = estimate.valves.map((item) => {
                    if (item.lineId !== row.lineId) return item
                    const hours = { ...item.hours }
                    if (standard) {
                      hours.disassemble = standard.disassemble == null ? '' : String(standard.disassemble)
                      hours.machine = standard.machine == null ? '' : String(standard.machine)
                      hours.shopRepair = standard.shop_repair == null ? '' : String(standard.shop_repair)
                      hours.fieldRepair = standard.field_repair == null ? '' : String(standard.field_repair)
                      hours.assemble = standard.assemble == null ? '' : String(standard.assemble)
                      hours.actuator = standard.actuator == null ? '' : String(standard.actuator)
                    }
                    return { ...item, estimateAs: value, estimateAsTouched: true, lockedHours: [], hours, tooling: standard?.tool_desc || item.tooling, toolPn: standard?.tool_pn || item.toolPn }
                  })
                  patchEstimate({ valves })
                }} />
                {!standard && row.estimateAs === '' ? <p className="mut">No standard hours</p> : null}
                <div className="grid">
                  {HOUR_FIELDS.map(([field, label]) => (
                    <Field key={field} id={`${row.lineId}-${field}`} label={label} error={nonNegativeError(row.hours[field])} value={row.hours[field]} locked={row.lockedHours.includes(field)} disabled={disabled} onChange={(value) => {
                      const valves = estimate.valves.map((item) => item.lineId === row.lineId ? { ...item, hours: { ...item.hours, [field]: value }, lockedHours: [...new Set([...item.lockedHours, field])] } : item)
                      patchEstimate({ valves })
                    }} />
                  ))}
                  <p className="big">Total {total}</p>
                  <Field id={`${row.lineId}-tool`} label="Tooling" need={false} value={row.tooling} disabled={disabled} onChange={(value) => patchEstimate({ valves: estimate.valves.map((item) => item.lineId === row.lineId ? { ...item, tooling: value } : item) })} />
                  <Field id={`${row.lineId}-pn`} label="Tool P/N" need={false} value={row.toolPn} disabled={disabled} onChange={(value) => patchEstimate({ valves: estimate.valves.map((item) => item.lineId === row.lineId ? { ...item, toolPn: value } : item) })} />
                  {canReadCosts && !moneyHidden ? (
                    <>
                      <Field id={`${row.lineId}-cost`} label="Parts cost" need={false} error={nonNegativeError(costs?.partsCost[row.lineId] ?? '')} value={costs?.partsCost[row.lineId] ?? ''} disabled={moneyLocked} onChange={(value) => queueMoney({ ...(costs ?? emptyCostDoc()), partsCost: { ...(costs?.partsCost ?? {}), [row.lineId]: value } })} />
                      <p className="mut">Parts sell {priced.result.partsSell[index] ? Math.round(priced.result.partsSell[index]) : '—'}</p>
                    </>
                  ) : null}
                </div>
                {row.lockedHours.length ? <button type="button" className="btn" disabled={disabled} onClick={() => patchEstimate({ valves: estimate.valves.map((item) => item.lineId === row.lineId ? { ...item, lockedHours: [] } : item) })}>Reset to standard</button> : null}
              </div>
            )
          })}
        </section>
      </div>
      <aside className="side">
        <section className="card">
          <h2>Hours</h2>
          {(() => {
            const labor = laborBalance(priced.result)
            return (
              <>
                <p>Required labor {labor.required}</p>
                <p>Scheduled crew hours {labor.scheduled}</p>
                <p>{labor.shortBy > 0 ? `Short by ${labor.shortBy}` : `Extra ${labor.extra}`}</p>
                <p>Setup allowance {labor.setupAllowance}</p>
              </>
            )
          })()}
          <p className="mut">Field {priced.result.fieldValveHours} · Shop {priced.result.shopValveHours}</p>
          <p className="mut">Techs {priced.result.techReg} / {priced.result.techOT} / {priced.result.techDT}</p>
          <p className="mut">Supervisors {priced.result.superReg} / {priced.result.superOT} / {priced.result.superDT}</p>
          {priced.result.tripCount === 0 && priced.result.fieldValveHours > 0 ? (
            <p>{priced.result.fieldValveHours} hours of take-apart, assembly and field work are not in this price, same as the Excel RFQ.</p>
          ) : null}
        </section>
        {canReadCosts && !moneyHidden ? (
          <section className="card">
            <h2>Price</h2>
            {priced.price.missingRates.length || priced.flights.missing ? (
              <p className="banner">Set the {RATE_LABELS[priced.flights.missing || priced.price.missingRates[0]] ?? 'rate'}.</p>
            ) : (
              <>
                <p>Crew {Math.round(crew)}</p>
                <p>Shop {Math.round(shop)}</p>
                <p>Travel {Math.round(travel)}</p>
                <p>Parts {Math.round(priced.result.partsSellTotal)}</p>
                <p>Other {num(costs?.otherCharges ?? '')}</p>
                <p className="big">Suggested {priced.suggested}</p>
              </>
            )}
            <button type="button" className="btn" onClick={() => setShowLines((value) => !value)}>{showLines ? 'Hide lines' : 'See every line'}</button>
            {showLines ? priced.price.lines.map((line) => (
              <p key={line.key}>{RATE_LABELS[line.key]} · {line.quantity} × {line.rate ?? '—'} = {Math.round(line.amount)}</p>
            )) : null}
            <Field id="rfq-other" label="Other charges" need={false} error={nonNegativeError(costs?.otherCharges ?? '')} value={costs?.otherCharges ?? ''} disabled={moneyLocked} onChange={(value) => queueMoney({ ...(costs ?? emptyCostDoc()), otherCharges: value })} />
            <Field id="rfq-price" label="Price to quote" need={false} error={nonNegativeError(costs?.priceToQuote ?? '')} value={costs?.priceLocked ? costs.priceToQuote : priced.suggested == null ? '' : String(priced.suggested)} disabled={moneyLocked} onChange={(value) => queueMoney({ ...(costs ?? emptyCostDoc()), priceToQuote: value, priceLocked: true })} />
            {split ? <p className="mut">By valve {split.perItem.join(', ')}. Rounding {quote! - split.perItemTotal}.</p> : null}
            <h3>Vendors</h3>
            {(costs?.vendors ?? []).map((vendor, index) => (
              <div key={vendor.id} className="grid">
                <Field id={`ven-${vendor.id}`} label="Vendor" need={false} value={vendor.vendor} disabled={moneyLocked} onChange={(value) => {
                  const vendors = costs?.vendors.map((item, itemIndex) => itemIndex === index ? { ...item, vendor: value } : item) ?? []
                  void queueMoney({ ...(costs as RfqCostDoc), vendors })
                }} />
                <Field id={`po-${vendor.id}`} label="PO #" need={false} value={vendor.po} disabled={moneyLocked} onChange={(value) => {
                  const vendors = costs?.vendors.map((item, itemIndex) => itemIndex === index ? { ...item, po: value } : item) ?? []
                  void queueMoney({ ...(costs as RfqCostDoc), vendors })
                }} />
                <Field id={`vn-${vendor.id}`} label="Notes" need={false} value={vendor.notes} disabled={moneyLocked} onChange={(value) => {
                  const vendors = costs?.vendors.map((item, itemIndex) => itemIndex === index ? { ...item, notes: value } : item) ?? []
                  void queueMoney({ ...(costs as RfqCostDoc), vendors })
                }} />
              </div>
            ))}
            <button type="button" className="btn" disabled={moneyLocked} onClick={() => queueMoney({ ...(costs ?? emptyCostDoc()), vendors: [...(costs?.vendors ?? []), { id: crypto.randomUUID(), vendor: '', notes: '', po: '' }] })}>Add vendor</button>
          </section>
        ) : null}
      </aside>
    </div>
  )
}
