import animate from "tailwindcss-animate";

/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        border: 'hsl(var(--border))',
        input: 'hsl(var(--input))',
        ring: 'hsl(var(--ring))',
        background: 'hsl(var(--background))',
        foreground: 'hsl(var(--foreground))',
        primary: {
          DEFAULT: 'hsl(var(--primary))',
          foreground: 'hsl(var(--primary-foreground))',
        },
        secondary: {
          DEFAULT: 'hsl(var(--secondary))',
          foreground: 'hsl(var(--secondary-foreground))',
        },
        destructive: {
          DEFAULT: 'hsl(var(--destructive))',
          foreground: 'hsl(var(--destructive-foreground))',
        },
        muted: {
          DEFAULT: 'hsl(var(--muted))',
          foreground: 'hsl(var(--muted-foreground))',
        },
        accent: {
          DEFAULT: 'hsl(var(--accent))',
          foreground: 'hsl(var(--accent-foreground))',
        },
        popover: {
          DEFAULT: 'hsl(var(--popover))',
          foreground: 'hsl(var(--popover-foreground))',
        },
        card: {
          DEFAULT: 'hsl(var(--card))',
          foreground: 'hsl(var(--card-foreground))',
        },
        // 修改原因：卡片与页面底色在浅色模式下同为纯白，只能靠 1px 描边区分层级。
        // 修改方式：补充“底板 / 主表面 / 凹槽”三档表面与两档边线颜色。
        // 目的：后续去掉多余描边时，这些颜色可以直接承载层级，不需要每处再画一个框。
        void: 'hsl(var(--void))',
        surface: {
          DEFAULT: 'hsl(var(--surface))',
          inset: 'hsl(var(--surface-inset))',
        },
        edge: {
          DEFAULT: 'hsl(var(--edge))',
          subtle: 'hsl(var(--edge-subtle))',
        },
      },
      // 修改原因：全站圆角原本有 rounded / -sm / -md / -lg / -xl / -2xl 六档，实际尺寸分别是
      // 4px、4px、10px、12px、12px、16px，同一视野内经常同时出现四种半径，几何关系不一致。
      // 修改方式：所有圆角档位统一映射到布尔平面几何令牌（--sub-r / --ctrl-r / --box-r）。
      // 目的：现有 className 不必逐个改写即可收敛到同一套小圆弧家族，新代码也只能用到这三档。
      borderRadius: {
        DEFAULT: 'var(--sub-r)',
        sm: 'var(--sub-r)',
        md: 'var(--ctrl-r)',
        lg: 'var(--box-r)',
        xl: 'var(--box-r)',
        '2xl': 'var(--box-r)',
        '3xl': 'var(--box-r)',
      },
    },
  },
  plugins: [animate],
}