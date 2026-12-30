/**
 * Confirmation for a real session-cookie name change. Applying it revokes every
 * session, including this browser, so the consequence is stated next to the
 * confirm button. Presentational only: the container owns the request.
 *
 * Escape/Tab are claimed in the capture phase so the host settings panel does
 * not close underneath the dialog; Escape is ignored while saving.
 */

import { useEffect, useRef } from 'react'
import { Button } from './ui.jsx'
import { DESC, T } from './styles.js'

export function CookieNameDialog({
  t, currentName, targetName, reset, saving, hint, onConfirm, onCancel,
}) {
  const panelRef = useRef(null)

  useEffect(() => {
    const focusables = () => {
      const panel = panelRef.current
      if (panel === null) return []
      return [...panel.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')]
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
      if (panel === null) return
      if (items.length === 0) {
        // All buttons are disabled while saving: keep Tab from escaping.
        claim(event)
        return
      }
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

  const titleId = 'dsh-auth-gateway-cookie-name-dialog-title'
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
            {reset ? t('cookieName.dialog.resetTitle') : t('cookieName.dialog.title')}
          </h3>
          <Button
            variant="ghost" onClick={onCancel} disabled={saving}
            style={{ height: '28px', width: '28px', padding: 0, borderRadius: '8px' }}
          >✕</Button>
        </div>
        <div style={{ padding: '0 24px' }}>
          <p style={{ ...DESC, margin: '8px 0 12px' }}>
            {t('cookieName.dialog.body', { from: currentName, to: targetName })}
          </p>
          <p style={{
            margin: '0 0 16px', padding: '10px 12px', borderRadius: '10px',
            background: T.bg1, border: `1px solid ${T.border}`,
            fontSize: '13px', lineHeight: '20px', color: T.textSecondary,
          }}>
            {t('cookieName.dialog.consequence')}
          </p>
          {hint !== null && (
            <p
              role="status"
              aria-live="polite"
              style={{
                margin: '0 0 12px', fontSize: '13px', lineHeight: '20px',
                color: hint.tone === 'warn' ? T.danger : T.textSecondary,
              }}
            >{hint.text}</p>
          )}
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', padding: '0 24px 24px', marginTop: '20px' }}>
          <Button variant="outline" onClick={onCancel} disabled={saving} autoFocus>{t('dialog.cancel')}</Button>
          <Button variant="primary" onClick={onConfirm} disabled={saving}>
            {saving
              ? t('cookieName.dialog.saving')
              : (reset ? t('cookieName.dialog.confirmReset') : t('cookieName.dialog.confirm'))}
          </Button>
        </div>
      </div>
    </div>
  )
}
