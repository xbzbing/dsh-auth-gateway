/**
 * Trusted-proxy card: which peers' forwarding headers may be believed when
 * the gateway resolves a request's source address (audit IP, lockout and OTP
 * rate-limit keys — lib/client-ip.js).
 *
 * Presentational only: the container owns every piece of state and both
 * requests (POST /login-api/trusted-proxies, save and reset). The password
 * field lives inline rather than in a dialog because the editor itself is a
 * form — a dialog would only wrap a form in a form.
 *
 * The security callout sits above the editor: what a wrong rule re-opens
 * (source spoofing) must be legible BEFORE the write, not after it.
 */

import { Icon, Pill, Button } from './ui.jsx'
import {
  CALLOUT, CARD, CARD_HEAD, CARD_TITLE, DESC, DESC_FLUSH, DIVIDER, FIELD_LABEL,
  INPUT, focusProps, META_ROW, ROW, T,
} from './styles.js'

/** One effective rule, as a chip. */
function RuleChip({ rule }) {
  return (
    <span style={{
      display: 'inline-flex', alignItems: 'center', height: '22px', padding: '0 8px',
      borderRadius: '6px', background: T.hover, color: T.textPrimary,
      fontSize: '12px', lineHeight: '18px', fontFamily: 'ui-monospace, monospace',
    }}>{rule}</span>
  )
}

export function ProxyTrustCard({
  t, rules, source, peer, header, draft, password, saving, hint,
  onDraftChange, onPasswordChange, onAddPeer, onSave, onReset,
}) {
  const dirty = draft !== rules.join('\n')
  return (
    <div style={CARD}>
      <div style={CARD_HEAD}>
        <Icon name="shield" size={16} color={T.textSecondary} />
        <span style={CARD_TITLE}>{t('proxy.title')}</span>
        <Pill tone={rules.length > 0 ? 'success' : 'neutral'}>
          {rules.length > 0 ? t('proxy.pill.on') : t('proxy.pill.off')}
        </Pill>
      </div>
      <p style={DESC}>{t('proxy.desc')}</p>

      {/* Which header this deployment believes: the operator's proxy must
          overwrite or append exactly that one — the other is never read. */}
      <p style={{ ...DESC_FLUSH, marginBottom: '10px', color: T.textSecondary, fontSize: '12px', lineHeight: '18px' }}>
        {t('proxy.header', { header })}
      </p>

      {/* The consequence, stated where the decision is made. */}
      <div style={CALLOUT}>
        <Icon name="alert" size={16} color={T.danger} style={{ marginTop: '2px' }} />
        <p style={{ ...DESC_FLUSH, color: T.textSecondary }}>{t('proxy.risk')}</p>
      </div>

      <div style={{ ...META_ROW, marginTop: '10px' }}>
        <span>
          {source === 'panel' ? t('proxy.source.panel') : t('proxy.source.deployment')}
        </span>
      </div>

      {/* Effective rules now in force. */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginTop: '8px' }}>
        {rules.length === 0
          ? <span style={{ fontSize: '12px', lineHeight: '18px', color: T.textTertiary }}>{t('proxy.rules.none')}</span>
          : rules.map((rule) => <RuleChip key={rule} rule={rule} />)}
      </div>

      <div style={DIVIDER} />

      <div style={FIELD_LABEL}>{t('proxy.rules.label')}</div>
      <textarea
        value={draft}
        disabled={saving}
        rows={3}
        spellCheck={false}
        aria-label={t('proxy.rules.label')}
        placeholder={t('proxy.rules.placeholder')}
        onChange={(e) => onDraftChange(e.currentTarget.value)}
        style={{
          ...INPUT, height: 'auto', minHeight: '66px', padding: '8px 12px',
          resize: 'vertical', fontFamily: 'ui-monospace, monospace', fontSize: '12px',
          lineHeight: '18px',
        }}
        {...focusProps}
      />

      {/* The one address the admin cannot look up anywhere else: the socket
          peer of THIS request — i.e. the proxy in front of the gateway. */}
      {peer !== null && (
        <div style={{ ...ROW, marginTop: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
          <span style={{ fontSize: '12px', lineHeight: '18px', color: T.textSecondary }}>
            {t('proxy.peer', { peer })}
          </span>
          <Button variant="outline" disabled={saving} onClick={onAddPeer}>
            {t('proxy.peer.add')}
          </Button>
        </div>
      )}

      <div style={{ ...ROW, marginTop: '10px' }}>
        <input
          type="password"
          value={password}
          disabled={saving}
          autoComplete="current-password"
          aria-label={t('proxy.confirm.label')}
          placeholder={t('proxy.confirm.placeholder')}
          onChange={(e) => onPasswordChange(e.currentTarget.value)}
          style={INPUT}
          {...focusProps}
        />
      </div>

      <div style={{ ...ROW, marginTop: '10px' }}>
        <Button disabled={saving || password.length === 0 || !dirty} onClick={onSave}>
          {saving ? t('proxy.confirm.saving') : t('proxy.save')}
        </Button>
        <Button
          variant="outline"
          disabled={saving || source !== 'panel' || password.length === 0}
          onClick={onReset}
        >
          {t('proxy.reset')}
        </Button>
      </div>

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
