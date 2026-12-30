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
  // Geometry lives on the host's icon grid: the shell's own nav glyphs are
  // drawn in a 16-unit viewBox and fill it (see dsh-client-ui-settings-general
  // `navIcon` → 16px icons), so a glyph drawn in a 20-unit box renders ~20%
  // narrower than its neighbours. Every path below spans roughly 2..14 of the
  // 16-unit box, which is the host's optical frame.
  const paths = {
    // Padlock: the login gate itself. Proportions matter more than the box: a
    // body wider than ~1.4:1 with a short, narrow shackle reads as a suitcase,
    // not a lock (the first pass here was 11.4 x 7 with the shackle arc sitting
    // straight on the lid, and it read as exactly that). Body 9.2 x 7.5
    // (1.23:1), corner radius 21% of the height, shackle 58% of the body width
    // with legs long enough (legs + radius = 5.2) that the U is legible at 16px.
    lock: (
      <>
        <rect x="3.4" y="6.85" width="9.2" height="7.5" rx="1.55" />
        <path d="M5.35 6.85V4.3a2.65 2.65 0 0 1 5.3 0v2.55" />
      </>
    ),
    // Key: the password.
    key: (
      <>
        <circle cx="5.6" cy="10.4" r="2.4" />
        <path d="M7.3 8.7l5.4-5.4M10.6 5.4l1.7 1.7M12.7 3.3l1.7 1.7" />
      </>
    ),
    // Shield: transport/cookie protection.
    shield: <path d="M8 2.2l5.7 2.1v4.2c0 3.3-2.3 6-5.7 7.3-3.4-1.3-5.7-4-5.7-7.3V4.3z" />,
    // Two overlapping rounded squares: the live session.
    session: (
      <>
        <rect x="2.2" y="2.2" width="7.8" height="7.8" rx="1.7" />
        <rect x="6" y="6" width="7.8" height="7.8" rx="1.7" />
      </>
    ),
    // Circled i: about / neutral note.
    info: (
      <>
        <circle cx="8" cy="8" r="6.2" />
        <path d="M8 7.2v4.2M8 5.1v.3" />
      </>
    ),
    // Triangle: a consequence the operator must read before acting.
    alert: (
      <>
        <path d="M8 2.6l6.2 10.9H1.8z" />
        <path d="M8 6.9v4M8 12.6v.3" />
      </>
    ),
  }
  return (
    <svg
      width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true"
      // 1.3 is the host's own "medium" icon weight (ICON_MEDIUM_STROKE in
      // dsh-client-ui-primitives); at 1.5 these 16px glyphs read heavier — and
      // therefore blockier — than the shell's nav icons next to them.
      stroke={color} strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round"
      style={{ flexShrink: 0, display: 'block', ...style }}
    >
      {paths[name] ?? paths.info}
    </svg>
  )
}

/** dsh-styled button (design tokens, hover handled inline). */
export function Button({ variant = 'primary', disabled, onClick, children, full, style, autoFocus }) {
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
      autoFocus={autoFocus}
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
