/**
 * Session-persistence card: whether the session table survives a dsh restart,
 * and the password confirmation that guards the switch.
 *
 * Presentational only — the container owns the request
 * (POST /login-api/session-persistence) and every piece of state. The card's
 * job is to make the trade-off legible BEFORE the click: turning this on puts
 * live login tickets on disk, so the risk callout is part of the control, not
 * a footnote.
 */

import { Button, Icon, Pill, Switch } from './ui.jsx'
import {
  CALLOUT, CARD, CARD_HEAD, CARD_TITLE, DESC, DESC_FLUSH, DIVIDER, FIELD_LABEL, INNER_BOX, INPUT, META_ROW,
  ROW, TOGGLE_ROW, T, focusProps,
} from './styles.js'

export function SessionPersistenceCard({
  t, enabled, source, confirmOpen, password, saving, hint, onToggle, onPasswordChange,
  onConfirm, onCancel,
}) {
  return (
    <div style={CARD}>
      <div style={CARD_HEAD}>
        <Icon name="session" size={16} color={T.textSecondary} />
        <span style={CARD_TITLE}>{t('persist.title')}</span>
        <Pill tone={enabled ? 'success' : 'neutral'}>
          {enabled ? t('persist.pill.on') : t('persist.pill.off')}
        </Pill>
      </div>
      <p style={DESC}>{t('persist.desc')}</p>

      {/* The consequence, stated where the decision is made. */}
      <div style={CALLOUT}>
        <Icon name="alert" size={16} color={T.danger} style={{ marginTop: '2px' }} />
        <p style={{ ...DESC_FLUSH, color: T.textSecondary }}>{t('persist.risk')}</p>
      </div>

      <div style={{ ...META_ROW, marginTop: '10px' }}>
        <span>
          {source === 'panel' ? t('persist.source.panel') : t('persist.source.deployment')}
        </span>
      </div>

      <div style={DIVIDER} />

      <div style={TOGGLE_ROW}>
        <span style={{ fontSize: '13px', lineHeight: '20px', color: T.textPrimary }}>
          {t('persist.toggle.label')}
        </span>
        <Switch
          checked={enabled}
          disabled={saving}
          onChange={onToggle}
          label={t('persist.toggle.label')}
        />
      </div>

      {/* Flipping the switch never applies on its own: a fresh password check
          stands between the click and the write. */}
      {confirmOpen && (
        <div style={{ ...INNER_BOX, marginTop: '10px' }}>
          <label htmlFor="dsh-auth-gateway-persist-password" style={FIELD_LABEL}>
            {t('persist.confirm.label')}
          </label>
          <input
            id="dsh-auth-gateway-persist-password"
            type="password"
            placeholder={t('persist.confirm.placeholder')}
            value={password}
            onChange={(e) => onPasswordChange(e.target.value)}
            style={INPUT}
            autoFocus
            disabled={saving}
            {...focusProps}
            // Enter must obey the same in-flight rule as the button: a second
            // submit while the first is saving would POST twice (two record
            // writes, and a duplicate wrong-password attempt when the password
            // is wrong).
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !saving && password.length > 0) onConfirm()
            }}
          />
          <div style={ROW}>
            <Button variant="primary" onClick={onConfirm} disabled={saving || password.length === 0}>
              {saving ? t('persist.confirm.saving') : t('persist.confirm.submit')}
            </Button>
            <Button variant="outline" onClick={onCancel} disabled={saving}>{t('dialog.cancel')}</Button>
          </div>
        </div>
      )}

      {hint !== null && (
        // A live region: a save result (or a refusal) must reach a screen
        // reader, not just the eye — the colour alone carries no meaning.
        <p
          role="status"
          aria-live="polite"
          style={{
            ...DESC_FLUSH,
            marginTop: '10px',
            color: hint.tone === 'warn' ? T.danger : T.textSecondary,
          }}
        >{hint.text}</p>
      )}
    </div>
  )
}
