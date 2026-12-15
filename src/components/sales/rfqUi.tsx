import { useId, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { withCurrentOption } from '../../lib/rfqForm'

export function SalesBackLink({ onSave }: { onSave?: () => Promise<boolean | void> }) {
  const navigate = useNavigate()
  return (
    <a className="back" href="/resources/sales" onClick={(event) => {
      if (!onSave) return
      event.preventDefault()
      event.stopPropagation()
      void Promise.resolve(onSave()).then((ok) => {
        if (ok !== false) navigate('/resources/sales')
      })
    }}>← Sales</a>
  )
}

export function Help({ text }: { text: string }) {
  const [open, setOpen] = useState(false)
  return (
    <span className="help">
      <button type="button" aria-expanded={open} aria-label="Help" onClick={() => setOpen((value) => !value)}>i</button>
      {open ? <p role="note">{text}</p> : null}
    </span>
  )
}

type FieldProps = {
  id: string
  label: string
  value: string
  onChange?: (value: string) => void
  help?: string
  locked?: boolean
  bad?: boolean
  options?: string[]
  textarea?: boolean
  disabled?: boolean
  need?: boolean
  wide?: boolean
  type?: string
  readOnly?: boolean
  placeholder?: string
  error?: string | null
}

export function Field({
  id, label, value, onChange, help, locked, bad, options, textarea, disabled, need = true, wide, type = 'text', readOnly, placeholder, error,
}: FieldProps) {
  const blank = need && !value.trim()
  const className = `f${wide ? ' wide' : ''}${blank ? ' need' : ''}${locked && value.trim() ? ' chg' : ''}${bad || error ? ' bad' : ''}`
  const choices = options ? withCurrentOption(options, value) : undefined
  return (
    <label className={className} htmlFor={id}>
      <span>{label}{help ? <Help text={help} /> : null}</span>
      {choices ? (
        <select id={id} value={value} disabled={disabled} onChange={(event) => onChange?.(event.target.value)}>
          <option value=""> </option>
          {choices.map((option) => <option key={option} value={option}>{option}</option>)}
        </select>
      ) : textarea ? (
        <textarea id={id} value={value} disabled={disabled} readOnly={readOnly} placeholder={placeholder} onChange={(event) => onChange?.(event.target.value)} />
      ) : (
        <input id={id} type={type} value={value} disabled={disabled} readOnly={readOnly} placeholder={placeholder} onChange={(event) => onChange?.(event.target.value)} />
      )}
      {error ? <small className="err">{error}</small> : null}
    </label>
  )
}

export function Combo({
  id, label, value, options, onChange, help, locked, disabled, need = true,
}: {
  id: string
  label: string
  value: string
  options: string[]
  onChange: (value: string) => void
  help?: string
  locked?: boolean
  disabled?: boolean
  need?: boolean
}) {
  const listId = useId()
  const blank = need && !value.trim()
  return (
    <label className={`f${blank ? ' need' : ''}${locked && value.trim() ? ' chg' : ''}`} htmlFor={id}>
      <span>{label}{help ? <Help text={help} /> : null}</span>
      <input id={id} list={listId} value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)} />
      <datalist id={listId}>
        {withCurrentOption(options, value).map((option) => <option key={option} value={option} />)}
      </datalist>
    </label>
  )
}

export function Seg({
  label, value, options, onChange, help, disabled, need = true, name,
}: {
  label: string
  value: string
  options: string[]
  onChange: (value: string) => void
  help?: string
  disabled?: boolean
  need?: boolean
  name: string
}) {
  const blank = need && !value.trim()
  return (
    <div className={`f${blank ? ' need' : ''}`}>
      <span className="lbl">{label}{help ? <Help text={help} /> : null}</span>
      <div className="seg" role="radiogroup" aria-label={label}>
        {withCurrentOption(options, value).map((option) => (
          <label key={option}>
            <input type="radio" name={name} checked={value === option} disabled={disabled} onChange={() => onChange(option)} />
            {option}
          </label>
        ))}
      </div>
    </div>
  )
}

export function BlankList({ items }: { items: Array<{ id: string; label: string }> }) {
  if (!items.length) return <section className="card"><h2>All filled</h2><p className="mut">Nothing on this page is blank.</p></section>
  return (
    <section className="card">
      <h2>{items.length} still blank</h2>
      <div className="row" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
        {items.slice(0, 14).map((item) => (
          <button key={item.id} type="button" className="btn" onClick={() => document.getElementById(item.id)?.scrollIntoView({ behavior: 'smooth', block: 'center' })}>
            {item.label}
          </button>
        ))}
        {items.length > 14 ? <p className="mut">And {items.length - 14} more.</p> : null}
      </div>
    </section>
  )
}

export function Card({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="card">
      <div className="spread"><h2>{title}</h2>{action}</div>
      {children}
    </section>
  )
}
