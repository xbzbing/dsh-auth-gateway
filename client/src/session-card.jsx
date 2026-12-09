/**
 * Session card: the "signed in" state and the sign-out action.
 *
 * Presentational only — the container owns the logout request and redirect.
 */

import { Button, Icon, Pill } from './ui.jsx'
import { CARD_FOOT, CARD_HEAD_TIGHT, CARD_TITLE, DESC_TIGHT, SIDE_BOX, T } from './styles.js'

export function SessionCard({ t, onLogout }) {
  return (
    <div style={SIDE_BOX}>
      <div style={CARD_HEAD_TIGHT}>
        <Icon name="session" size={16} color={T.textSecondary} />
        <span style={CARD_TITLE}>{t('session.title')}</span>
        <Pill>{t('session.loggedIn')}</Pill>
      </div>
      <p style={DESC_TIGHT}>{t('session.desc')}</p>
      <div style={CARD_FOOT}>
        <Button variant="dangerOutline" onClick={onLogout}>{t('session.logout')}</Button>
      </div>
    </div>
  )
}
