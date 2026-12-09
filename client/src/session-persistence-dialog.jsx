/**
 * Session-persistence confirmation dialog.
 *
 * The switch in the card never applies on its own: flipping it opens this
 * dialog for the TARGET state, and only the password-confirmed submit posts.
 * Flipping the same way is what turns persistence ON (live tickets go to
 * disk), turning it OFF deletes the file — both are security-state changes,
 * so the consequence is stated here, next to the confirm button, instead of
 * being relegated to a footnote under the switch.
 *
 * Presentational only: the container owns the decision, the request and the
 * hint (a wrong password keeps the dialog open with the server's message).
 *
 * Dialog pattern copied from ./otp-setup-dialog.jsx (mask + blur, rounded
 * panel, footer actions) so the panel keeps one dialog language.
 */

import { useEffect, useRef } from 'react'
import { Button } from './ui.jsx'
import { DESC, FIELD_LABEL, INPUT, T, focusProps } from './styles.js'

/**
 * @param {object} props
 * @param {(key: string, vars?: object) => string} props.t - bound translator.
 * @param {boolean} props.target - the state the operator asked for.
 * @param {string} props.password - current-password field value.
 * @param {boolean} props.saving - request in flight.
 * @param {{tone: 'success'|'warn', text: string}|null} props.hint - server answer / refusal.
 * @param {(value: string) => void} props.onPasswordChange
 * @param {() => void} props.onConfirm
 * @param {() => void} props.onCancel
 */
export function SessionPersistenceDialog({
  t, target, password, saving, hint, onPasswordChange, onConfirm, onCancel,
}) {
  const panelRef = useRef(null)

  // The settings panel underneath registers its OWN document-level Escape
  // (host `useModalLayer`, bubble phase) and would close with us still open.
  // Claim Escape/Tab in the CAPTURE phase and mark the event handled, so the
  // host sees a handled key and stops: Escape closes only this dialog, and Tab
  // cycles inside it instead of wandering into the cards behind the mask.
  // Escape is ignored while the request is in flight (the operator must see
  // the result of a write that already reached the server).
  useEffect(() => {
    const focusables = () => {
      const panel = panelRef.current
      if (panel === null) return []
      return [...panel.querySelectorAll('button, input, [href], select, textarea, [tabindex]:not([tabindex="-1"])')]
        .filter((element) => !element.disabled && element.offsetParent !== null)
    }
    const claim = (event) => {
      event.preventDefault()
      event.stopImmediatePropagation()
    }
    const onKey = (event) => {
      if (event.key === 'Escape') {
        claim(event)
        if (!saving) onCancel()
        return
      }
      if (event.key !== 'Tab') return
      const panel = panelRef.current
      const items = focusables()
      if (panel === null || items.length === 0) return
      const first = items[0]
      const last = items[items.length - 1]
      const active = document.activeElement
      if (!panel.contains(active)) {
        claim(event)
        first.focus()
        return
      }
      if (!event.shiftKey && active === last) {
        claim(event)
        first.focus()
      } else if (event.shiftKey && active === first) {
        claim(event)
        last.focus()
      }
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [onCancel, saving])

  const titleId = 'dsh-auth-gateway-persist-dialog-title'
  return (
    <div
      role="presentation"
      style={{
        position: 'fixed', inset: 0, zIndex: 1000, display: 'flex',
        alignItems: 'center', justifyContent: 'center', padding: '24px',
      }}
      onClick={saving ? undefined : onCancel}
    >
      <div style={{ position: 'absolute', inset: 0, background: T.mask1, backdropFilter: T.maskBlur }} />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        style={{
          position: 'relative', boxSizing: 'border-box', background: T.bg2,
          borderRadius: '24px', boxShadow: T.shadow3, border: `1px solid ${T.border}`,
          width: 'min(420px, 100%)', maxHeight: 'calc(100vh - 48px)', overflow: 'auto',
        }}
        onClick={(event) => event.stopPropagation()}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', padding: '20px 24px 4px' }}>
          <h3 id={titleId} style={{ margin: 0, fontSize: '16px', lineHeight: '24px', fontWeight: 500, color: T.textPrimary }}>
            {target ? t('persist.dialog.onTitle') : t('persist.dialog.offTitle')}
          </h3>
          <Button
            variant="ghost" onClick={onCancel} disabled={saving}
            style={{ height: '28px', width: '28px', padding: 0, borderRadius: '8px' }}
          >✕</Button>
        </div>
        <div style={{ padding: '0 24px' }}>
          <p style={{ ...DESC, margin: '8px 0 16px' }}>
            {target ? t('persist.dialog.onBody') : t('persist.dialog.offBody')}
          </p>
          <label htmlFor="dsh-auth-gateway-persist-dialog-password" style={FIELD_LABEL}>
            {t('persist.confirm.label')}
          </label>
          <input
            id="dsh-auth-gateway-persist-dialog-password"
            type="password"
            placeholder={t('persist.confirm.placeholder')}
            value={password}
            onChange={(event) => onPasswordChange(event.target.value)}
            style={INPUT}
            autoFocus
            disabled={saving}
            {...focusProps}
            // Enter obeys the same in-flight rule as the button: a second
            // submit while the first is saving would POST twice (two record
            // writes, and a duplicate wrong-password attempt when it fails).
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !saving && password.length > 0) onConfirm()
            }}
          />
          {hint !== null && (
            <p
              role="status"
              aria-live="polite"
              style={{
                margin: '10px 0 0', fontSize: '13px', lineHeight: '20px',
                color: hint.tone === 'warn' ? T.danger : T.textSecondary,
              }}
            >{hint.text}</p>
          )}
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', padding: '0 24px 24px', marginTop: '20px' }}>
          <Button variant="outline" onClick={onCancel} disabled={saving}>{t('dialog.cancel')}</Button>
          <Button variant="primary" onClick={onConfirm} disabled={saving || password.length === 0}>
            {saving
              ? t('persist.confirm.saving')
              : (target ? t('persist.dialog.confirmOn') : t('persist.dialog.confirmOff'))}
          </Button>
        </div>
      </div>
    </div>
  )
}
