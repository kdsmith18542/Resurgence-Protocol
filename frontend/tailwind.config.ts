import type { Config } from 'tailwindcss'

/**
 * Every colour the site uses comes from CSS variables set in globals.css, so one
 * stylesheet serves both themes: Ledger (light) and Night ledger (dark). The
 * active theme is the `data-theme` attribute on <html>.
 *
 * The familiar Tailwind names are kept so existing pages still compile, but the
 * palette is narrowed on purpose: every blue, purple, cyan, teal, emerald, pink
 * and similar shade now resolves to the one accent colour, green and lime to
 * "good", red and rose to "bad", and yellow, amber and orange to "caution".
 * Grays follow the theme, so `bg-gray-800` is a white card in Ledger and a navy
 * card in Night ledger.
 */
const SHADES = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950] as const

function scale(name: string) {
  return Object.fromEntries(
    SHADES.map((s) => [s, `rgb(var(--c-${name}-${s}) / <alpha-value>)`]),
  )
}

const gray = scale('gray')
const accent = scale('accent')
const good = scale('good')
const bad = scale('bad')
const caution = scale('caution')

const config: Config = {
  content: [
    './src/pages/**/*.{js,ts,jsx,tsx,mdx}',
    './src/components/**/*.{js,ts,jsx,tsx,mdx}',
    './src/app/**/*.{js,ts,jsx,tsx,mdx}',
  ],
  theme: {
    extend: {
      colors: {
        // Semantic names for new code.
        ground: 'rgb(var(--c-ground) / <alpha-value>)',
        surface: 'rgb(var(--c-surface) / <alpha-value>)',
        inset: 'rgb(var(--c-inset) / <alpha-value>)',
        line: 'rgb(var(--c-line) / <alpha-value>)',
        ink: 'rgb(var(--c-ink) / <alpha-value>)',
        body: 'rgb(var(--c-body) / <alpha-value>)',
        muted: 'rgb(var(--c-muted) / <alpha-value>)',
        link: 'rgb(var(--c-link) / <alpha-value>)',
        accent,
        good,
        bad,
        caution,

        // Legacy names, narrowed to the palette above.
        gray,
        slate: gray,
        zinc: gray,
        neutral: gray,
        stone: gray,
        blue: accent,
        indigo: accent,
        violet: accent,
        purple: accent,
        fuchsia: accent,
        pink: accent,
        sky: accent,
        cyan: accent,
        teal: accent,
        emerald: accent,
        green: good,
        lime: good,
        red: bad,
        rose: bad,
        yellow: caution,
        amber: caution,
        orange: caution,
      },
      fontFamily: {
        sans: ['var(--font-sans)', 'system-ui', 'sans-serif'],
        display: ['var(--font-display)', 'var(--font-sans)', 'sans-serif'],
        mono: ['var(--font-mono)', 'ui-monospace', 'monospace'],
      },
      animation: {
        'pulse-slow': 'pulse 3s cubic-bezier(0.4, 0, 0.6, 1) infinite',
      },
    },
  },
  plugins: [],
}
export default config
