/**
 * Presentational primitives shared by the settings cards.
 *
 * Styling goes through dsh's own design tokens (see ./styles.js) so the panel
 * follows the host theme; hover is handled inline because these are plain
 * elements, not dsh primitives.
 */

import { T } from './styles.js'

/**
 * Inline SVG glyphs for the panel.
 *
 * Emoji were the previous markers: they render differently on every platform
 * (and not at all in some headless/remote sessions), and they cannot follow
 * the host theme. These paths use `currentColor`, so the surrounding text
 * color — including the active/hover state — is the only thing that decides
 * how they look.
 *
 * @param {object} props
 * @param {'lock'|'key'|'shield'|'session'|'info'|'alert'} props.name
 * @param {number} [props.size=16] - square edge in px.
 * @param {string} [props.color] - CSS color; defaults to `currentColor`.
 */
export function Icon({ name, size = 16, color = 'currentColor', style }) {
  const paths = {
    // Padlock: the login gate itself.
    lock: (
      <>
        <rect x="4.5" y="8" width="11" height="8.5" rx="2" />
        <path d="M6.75 8V6.25a3.25 3.25 0 0 1 6.5 0V8" />
      </>
    ),
    // Key: the password.
    key: (
      <>
        <circle cx="7.25" cy="12.75" r="2.75" />
        <path d="M10 10l6.5-6.5M13.5 6.5l2 2M15.5 4.5l2 2" />
      </>
    ),
    // Shield: transport/cookie protection.
    shield: <path d="M10 2.75l6 2.25v4.5c0 3.5-2.4 6.3-6 7.75-3.6-1.45-6-4.25-6-7.75V5z" />,
    // Two overlapping rounded squares: the live session.
    session: (
      <>
        <rect x="3.5" y="3.5" width="9" height="9" rx="2" />
        <rect x="7.5" y="7.5" width="9" height="9" rx="2" />
      </>
    ),
    // Circled i: about / neutral note.
    info: (
      <>
        <circle cx="10" cy="10" r="7.25" />
        <path d="M10 9v4.5M10 6.5v.5" />
      </>
    ),
    // Triangle: a consequence the operator must read before acting.
    alert: (
      <>
        <path d="M10 3.25l7.25 12.5H2.75z" />
        <path d="M10 8v3.75M10 13.75v.25" />
      </>
    ),
  }
  return (
    <svg
      width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true"
      stroke={color} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"
      style={{ flexShrink: 0, display: 'block', ...style }}
    >
      {paths[name] ?? paths.info}
    </svg>
  )
}

/** dsh-styled button (design tokens, hover handled inline). */
export function Button({ variant = 'primary', disabled, onClick, children, full, style }) {
  const kinds = {
    primary: { background: T.primaryFill, color: T.primaryForeground, hover: T.primaryHover },
    ghost: { background: 'transparent', color: T.textPrimary, hover: T.hover },
    outline: { background: 'transparent', color: T.textPrimary, hover: T.hover, border: `1px solid ${T.border}` },
    danger: { background: T.danger, color: '#fff', hover: T.dangerSoft },
    dangerOutline: { background: 'transparent', color: T.danger, hover: T.hoverDanger, border: `1px solid ${T.danger}` },
  }
  const k = kinds[variant]
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      onMouseEnter={(e) => { if (!disabled) e.currentTarget.style.background = k.hover }}
      onMouseLeave={(e) => { if (!disabled) e.currentTarget.style.background = k.background }}
      style={{
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '6px',
        height: '32px', padding: '0 14px', borderRadius: '8px', fontSize: '13px', lineHeight: '20px',
        fontWeight: 500, cursor: disabled ? 'not-allowed' : 'pointer', border: 'none', fontFamily: 'inherit',
        boxSizing: 'border-box', transition: 'background .15s ease',
        ...k, ...(full ? { width: '100%' } : {}), ...(disabled ? { opacity: 0.5 } : {}), ...style,
      }}
    >{children}</button>
  )
}

/**
 * Accessible on/off switch.
 *
 * A real `<button role="switch">` rather than a checkbox: it is a single
 * immediate action, the track/knob geometry is themeable through the design
 * tokens, and the state is announced correctly. It never mutates anything by
 * itself — the container decides what a flip means (here: open the password
 * confirmation).
 */
export function Switch({ checked, disabled, onChange, label }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => { if (!disabled) onChange(!checked) }}
      style={{
        position: 'relative', width: '36px', height: '20px', padding: 0, flexShrink: 0,
        borderRadius: '10px', border: 'none', cursor: disabled ? 'not-allowed' : 'pointer',
        background: checked ? T.brand : T.border, opacity: disabled ? 0.5 : 1,
        transition: 'background .15s ease', fontFamily: 'inherit',
      }}
    >
      <span
        aria-hidden="true"
        style={{
          position: 'absolute', top: '2px', left: checked ? '18px' : '2px',
          width: '16px', height: '16px', borderRadius: '8px', background: '#fff',
          boxShadow: '0 1px 2px rgba(0,0,0,.25)', transition: 'left .15s ease',
        }}
      />
    </button>
  )
}

/** Small status badge (success / warn / neutral tone). */
export function Pill({ children, tone = 'neutral' }) {
  const toneStyle = tone === 'success'
    ? { color: T.success, background: T.successBg }
    : tone === 'warn'
      ? { color: T.danger, background: T.dangerSoft }
      : { color: T.textSecondary, background: T.hover }
  return (
    <span style={{
      display: 'inline-flex', alignItems: 'center', height: '22px', padding: '0 10px',
      borderRadius: '11px', fontSize: '12px', lineHeight: '18px', ...toneStyle,
    }}>{children}</span>
  )
}

/**
 * Status / error banner below the cards, and the compact variant the setup
 * dialog renders inside its own body. One component so the two cannot drift
 * apart in colour or padding.
 */
export function StatusBanner({ status, compact = false }) {
  if (!status) return null
  const ok = status.type === 'success'
  return (
    <div style={compact ? {
      margin: '12px 0', padding: '8px 12px', borderRadius: '8px',
      fontSize: '12px', lineHeight: '18px',
      background: ok ? T.successBg : T.hoverDanger, color: ok ? T.success : T.danger,
    } : {
      marginTop: '12px', padding: '10px 14px', borderRadius: '10px',
      fontSize: '13px', lineHeight: '20px',
      background: ok ? T.successBg : T.hoverDanger, color: ok ? T.success : T.danger,
    }}>{status.message}</div>
  )
}
