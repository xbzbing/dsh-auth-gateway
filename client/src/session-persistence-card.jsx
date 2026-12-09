/**
 * Session-persistence card: whether the session table survives a dsh restart.
 *
 * Presentational only — the container owns the request
 * (POST /login-api/session-persistence) and every piece of state, and the
 * confirmation form lives in ./session-persistence-dialog.jsx: flipping the
 * switch opens that dialog, so this card never renders a submit button that
 * could apply the change without the password check.
 *
 * The risk callout stays next to the switch: the trade-off must be legible
 * BEFORE the click, not only inside the dialog.
 */

import { Icon, Pill, Switch } from './ui.jsx'
import {
  CALLOUT, CARD, CARD_HEAD, CARD_TITLE, DESC, DESC_FLUSH, DIVIDER, META_ROW,
  TOGGLE_ROW, T,
} from './styles.js'

export function SessionPersistenceCard({ t, enabled, source, saving, hint, onToggle }) {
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
      <p style={{ ...DESC_FLUSH, marginTop: '8px', color: T.textTertiary, fontSize: '12px', lineHeight: '18px' }}>
        {t('persist.toggle.hint')}
      </p>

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
