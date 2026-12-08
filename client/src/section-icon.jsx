/**
 * Navigation icon for our own settings section.
 *
 * dsh's settings shell picks a nav glyph by section id and falls back to the
 * settings gear for ids it does not know (SettingsRoot's `navIcon`) — which is
 * why a third-party section shows a gear. The shell exposes the official
 * `settings.section.icon` slot for exactly this: a registration whose id
 * equals the target section id replaces that fallback. No DOM poking, no style
 * injection — the shell keeps owning the button and the label.
 *
 * The glyph is drawn with `currentColor`, so the shell's own active/hover text
 * colour decides how it looks; `size` is whatever the shell asks for (16px in
 * the nav).
 */

import { Icon } from './ui.jsx'

/**
 * @param {object} props
 * @param {number} props.size - square edge in px, requested by the shell.
 * @param {boolean} props.active - whether this section is the selected one.
 */
export function SectionIcon({ size = 16, active = false }) {
  return (
    <Icon
      name="lock"
      size={size}
      // Active reads slightly stronger; the shell's colour already changes, so
      // this only adds weight rather than a second colour.
      style={{ opacity: active ? 1 : 0.75 }}
    />
  )
}
