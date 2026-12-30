/**
 * Session-cookie name card: the effective name, its source and the panel
 * editor. The container owns the confirmation dialog and POST request.
 */

import { Button, Icon, Pill } from './ui.jsx'
import { CARD, CARD_HEAD, CARD_TITLE, DESC, INPUT, T, focusProps } from './styles.js'

export function CookieNameCard({
  t, name, deploymentName, source, draft, saving, hint, onChange, onSave, onReset,
}) {
  return (
    <div style={CARD}>
      <div style={CARD_HEAD}>
        <Icon name="session" size={16} color={T.textSecondary} />
        <span style={CARD_TITLE}>{t('cookieName.title')}</span>
        <Pill tone={source === 'panel' ? 'success' : 'neutral'}>
          {source === 'panel' ? t('cookieName.source.panelShort') : t('cookieName.source.deploymentShort')}
        </Pill>
      </div>
      <p style={DESC}>{t('cookieName.desc')}</p>
      <p style={{ margin: '0 0 10px', fontSize: '12px', lineHeight: '18px', color: T.textTertiary }}>
        {t('cookieName.current', { name })}
        {' · '}
        {source === 'panel'
          ? t('cookieName.source.panel')
          : t('cookieName.source.deployment', { name: deploymentName })}
      </p>
      <label htmlFor="dsh-auth-gateway-cookie-name-input" style={{
        display: 'block', marginBottom: '6px', fontSize: '12px', lineHeight: '18px',
        fontWeight: 500, color: T.textSecondary,
      }}>
        {t('cookieName.label')}
      </label>
      <div style={{ maxWidth: '360px' }}>
        <input
          id="dsh-auth-gateway-cookie-name-input"
          type="text"
          value={draft}
          maxLength={128}
          autoComplete="off"
          spellCheck={false}
          disabled={saving}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => { if (event.key === 'Enter') onSave() }}
          style={INPUT}
          {...focusProps}
        />
      </div>
      <p style={{ margin: '6px 0 0', fontSize: '12px', lineHeight: '18px', color: T.textTertiary }}>
        {t('cookieName.rules')}
      </p>
      <div style={{ marginTop: '10px', display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
        <Button variant="primary" onClick={onSave} disabled={saving || draft === name}>
          {saving ? t('cookieName.saving') : t('cookieName.save')}
        </Button>
        {source === 'panel' && (
          <Button variant="outline" onClick={onReset} disabled={saving}>
            {t('cookieName.reset')}
          </Button>
        )}
        {hint !== null && (
          <span role="status" style={{ fontSize: '12px', lineHeight: '18px', color: hint.tone === 'warn' ? T.danger : T.textSecondary }}>
            {hint.text}
          </span>
        )}
      </div>
    </div>
  )
}
