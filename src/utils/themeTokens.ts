import type {AppAccentColor, ReaderFontFamily, ReaderTheme, UITheme} from '../types/library';

export interface UIThemeConfig {
  id: UITheme;
  label: string;
  description: string;
  isDark: boolean;
  canvasHex: string;
  surfaceHex: string;
  borderHex: string;
}

export function isDarkUiTheme(theme?: UITheme): boolean {
  if (!theme) return false;
  return UI_THEMES[theme]?.isDark === true;
}

export const UI_THEMES: Record<UITheme, UIThemeConfig> = {
  light: {
    id: 'light',
    label: 'Warm Studio',
    description: 'Clean stone neutral workspace',
    isDark: false,
    canvasHex: '#F7F7F5',
    surfaceHex: '#FFFFFF',
    borderHex: '#E5E5E0',
  },
  botanical: {
    id: 'botanical',
    label: 'Botanical Sage',
    description: 'Leafy olive canvas & sage folder cards',
    isDark: false,
    canvasHex: '#BAC6A7',
    surfaceHex: '#E3E9D2',
    borderHex: '#A7B593',
  },
  ivory: {
    id: 'ivory',
    label: 'Warm Ivory',
    description: 'Crisp sunlit linen & soft charcoal',
    isDark: false,
    canvasHex: '#FBF9F4',
    surfaceHex: '#FFFFFF',
    borderHex: '#E6E1D6',
  },
  parchment: {
    id: 'parchment',
    label: 'Archival Vellum',
    description: 'Warm sunlit archival workspace',
    isDark: false,
    canvasHex: '#F3ECE0',
    surfaceHex: '#FAF5EC',
    borderHex: '#DFD4C0',
  },
  sage: {
    id: 'sage',
    label: 'Sage Study',
    description: 'Calming botanical paper workspace',
    isDark: false,
    canvasHex: '#EAEEE9',
    surfaceHex: '#F4F7F3',
    borderHex: '#D4DDD3',
  },
  rosewood: {
    id: 'rosewood',
    label: 'Rosewood Clay',
    description: 'Gentle editorial blush clay workspace',
    isDark: false,
    canvasHex: '#F4EAE8',
    surfaceHex: '#FCF7F6',
    borderHex: '#E3D1CE',
  },
  nordic: {
    id: 'nordic',
    label: 'Nordic Mist',
    description: 'Cool Scandinavian slate & frost',
    isDark: false,
    canvasHex: '#EBF0F5',
    surfaceHex: '#F8FAFC',
    borderHex: '#D0DCE8',
  },
  dark: {
    id: 'dark',
    label: 'Slate Night',
    description: 'Balanced dark slate workspace',
    isDark: true,
    canvasHex: '#11141B',
    surfaceHex: '#181C25',
    borderHex: '#282E3B',
  },
  obsidian: {
    id: 'obsidian',
    label: 'Obsidian Ink',
    description: 'Deep low-glare neutral dark',
    isDark: true,
    canvasHex: '#0A0B0E',
    surfaceHex: '#13151B',
    borderHex: '#222631',
  },
  midnight: {
    id: 'midnight',
    label: 'Midnight Navy',
    description: 'Deep cobalt-ink study atmosphere',
    isDark: true,
    canvasHex: '#0D1526',
    surfaceHex: '#142038',
    borderHex: '#243456',
  },
  'tokyo-night': {
    id: 'tokyo-night',
    label: 'Tokyo Night',
    description: 'Cool indigo dusk & luminous ice-blue contrast',
    isDark: true,
    canvasHex: '#1A1B26',
    surfaceHex: '#24283B',
    borderHex: '#3B4261',
  },
  espresso: {
    id: 'espresso',
    label: 'Espresso Roast',
    description: 'Warm dark cocoa evening comfort',
    isDark: true,
    canvasHex: '#1A1512',
    surfaceHex: '#241E1A',
    borderHex: '#3A302A',
  },
};

export interface AccentConfig {
  id: AppAccentColor;
  label: string;
  hex: string;
  hoverHex: string;
  softBg: string;
}

export const ACCENT_COLORS: Record<AppAccentColor, AccentConfig> = {
  cobalt: {
    id: 'cobalt',
    label: 'Cobalt Ink',
    hex: '#2563EB',
    hoverHex: '#1D4ED8',
    softBg: 'rgba(37, 99, 235, 0.12)',
  },
  forest: {
    id: 'forest',
    label: 'Forest Green',
    hex: '#15803D',
    hoverHex: '#166534',
    softBg: 'rgba(21, 128, 61, 0.12)',
  },
  burgundy: {
    id: 'burgundy',
    label: 'Editorial Crimson',
    hex: '#BE123C',
    hoverHex: '#9F1239',
    softBg: 'rgba(190, 18, 60, 0.12)',
  },
  ochre: {
    id: 'ochre',
    label: 'Warm Ochre',
    hex: '#B45309',
    hoverHex: '#92400E',
    softBg: 'rgba(180, 83, 9, 0.12)',
  },
  indigo: {
    id: 'indigo',
    label: 'Royal Indigo',
    hex: '#4F46E5',
    hoverHex: '#4338CA',
    softBg: 'rgba(79, 70, 229, 0.12)',
  },
  graphite: {
    id: 'graphite',
    label: 'Editorial Graphite',
    hex: '#334155',
    hoverHex: '#1E293B',
    softBg: 'rgba(51, 65, 85, 0.14)',
  },
};

export interface ReaderThemeTokens {
  id: ReaderTheme;
  label: string;
  bg: string;
  surface: string;
  text: string;
  muted: string;
  border: string;
  swatch: string;
  isDark: boolean;
}

export const READER_THEMES: Record<ReaderTheme, ReaderThemeTokens> = {
  paper: {
    id: 'paper',
    label: 'Paper White',
    bg: 'bg-[#FAF9F6]',
    surface: 'bg-white',
    text: 'text-[#1C1B18]',
    muted: 'text-[#6A6760]',
    border: 'border-[#E6E3DC]',
    swatch: '#FAF9F6',
    isDark: false,
  },
  'e-ink': {
    id: 'e-ink',
    label: 'E-Ink Crisp',
    bg: 'bg-[#F2F2EE]',
    surface: 'bg-[#F9F9F6]',
    text: 'text-[#111111]',
    muted: 'text-[#52524E]',
    border: 'border-[#D5D5CE]',
    swatch: '#F2F2EE',
    isDark: false,
  },
  cream: {
    id: 'cream',
    label: 'Warm Cream',
    bg: 'bg-[#F9F4E8]',
    surface: 'bg-[#FDFBF5]',
    text: 'text-[#2B241A]',
    muted: 'text-[#776A58]',
    border: 'border-[#E7DFCD]',
    swatch: '#F9F4E8',
    isDark: false,
  },
  linen: {
    id: 'linen',
    label: 'Natural Linen',
    bg: 'bg-[#F4EEE4]',
    surface: 'bg-[#FBF8F1]',
    text: 'text-[#2B2620]',
    muted: 'text-[#736B60]',
    border: 'border-[#E0D6C5]',
    swatch: '#F4EEE4',
    isDark: false,
  },
  sepia: {
    id: 'sepia',
    label: 'Classic Sepia',
    bg: 'bg-[#F2E6D0]',
    surface: 'bg-[#F8EFE0]',
    text: 'text-[#3A2B18]',
    muted: 'text-[#7C674B]',
    border: 'border-[#DECBAE]',
    swatch: '#F2E6D0',
    isDark: false,
  },
  parchment: {
    id: 'parchment',
    label: 'Old Parchment',
    bg: 'bg-[#EAE0C8]',
    surface: 'bg-[#F1E8D4]',
    text: 'text-[#2E2519]',
    muted: 'text-[#6D5F4B]',
    border: 'border-[#D1C3A5]',
    swatch: '#EAE0C8',
    isDark: false,
  },
  sage: {
    id: 'sage',
    label: 'Calm Sage',
    bg: 'bg-[#E5ECE6]',
    surface: 'bg-[#EFF4EF]',
    text: 'text-[#1D2D21]',
    muted: 'text-[#556B5B]',
    border: 'border-[#C8D7CA]',
    swatch: '#E5ECE6',
    isDark: false,
  },
  'botanical-leaf': {
    id: 'botanical-leaf',
    label: 'Botanical Leaf',
    bg: 'bg-[#CBD6BC]',
    surface: 'bg-[#E5EBD7]',
    text: 'text-[#1E2819]',
    muted: 'text-[#4F5D46]',
    border: 'border-[#B0BE9C]',
    swatch: '#CBD6BC',
    isDark: false,
  },
  'solarized-light': {
    id: 'solarized-light',
    label: 'Solarized Light',
    bg: 'bg-[#FDF6E3]',
    surface: 'bg-[#EEE8D5]',
    text: 'text-[#586E75]',
    muted: 'text-[#839496]',
    border: 'border-[#DDD6C1]',
    swatch: '#FDF6E3',
    isDark: false,
  },
  dusk: {
    id: 'dusk',
    label: 'Soft Dusk',
    bg: 'bg-[#262933]',
    surface: 'bg-[#2F3340]',
    text: 'text-[#E7E9EE]',
    muted: 'text-[#A2A8B8]',
    border: 'border-[#3E4455]',
    swatch: '#262933',
    isDark: true,
  },
  nord: {
    id: 'nord',
    label: 'Nord Polar',
    bg: 'bg-[#2E3440]',
    surface: 'bg-[#3B4252]',
    text: 'text-[#ECEFF4]',
    muted: 'text-[#A3B1C6]',
    border: 'border-[#4C566A]',
    swatch: '#2E3440',
    isDark: true,
  },
  'ocean-dusk': {
    id: 'ocean-dusk',
    label: 'Ocean Dusk',
    bg: 'bg-[#102030]',
    surface: 'bg-[#172C40]',
    text: 'text-[#E1EEF8]',
    muted: 'text-[#8BB0CC]',
    border: 'border-[#25445E]',
    swatch: '#102030',
    isDark: true,
  },
  'solarized-dark': {
    id: 'solarized-dark',
    label: 'Solarized Dark',
    bg: 'bg-[#002B36]',
    surface: 'bg-[#073642]',
    text: 'text-[#93A1A1]',
    muted: 'text-[#657B83]',
    border: 'border-[#0E4654]',
    swatch: '#002B36',
    isDark: true,
  },
  forest: {
    id: 'forest',
    label: 'Forest Night',
    bg: 'bg-[#142019]',
    surface: 'bg-[#1B2B22]',
    text: 'text-[#DCE8DF]',
    muted: 'text-[#8DA996]',
    border: 'border-[#2B4034]',
    swatch: '#142019',
    isDark: true,
  },
  pine: {
    id: 'pine',
    label: 'Deep Pine',
    bg: 'bg-[#101914]',
    surface: 'bg-[#17241D]',
    text: 'text-[#E2EFE6]',
    muted: 'text-[#8AA895]',
    border: 'border-[#24382C]',
    swatch: '#101914',
    isDark: true,
  },
  mocha: {
    id: 'mocha',
    label: 'Warm Mocha',
    bg: 'bg-[#211A16]',
    surface: 'bg-[#2B221D]',
    text: 'text-[#EFE5DC]',
    muted: 'text-[#B39E90]',
    border: 'border-[#3E322B]',
    swatch: '#211A16',
    isDark: true,
  },
  gruvbox: {
    id: 'gruvbox',
    label: 'Gruvbox Dark',
    bg: 'bg-[#282828]',
    surface: 'bg-[#32302F]',
    text: 'text-[#EBDBB2]',
    muted: 'text-[#A89984]',
    border: 'border-[#504945]',
    swatch: '#282828',
    isDark: true,
  },
  night: {
    id: 'night',
    label: 'Obsidian Dark',
    bg: 'bg-[#121417]',
    surface: 'bg-[#1B1F24]',
    text: 'text-[#E4E7EC]',
    muted: 'text-[#98A2B3]',
    border: 'border-[#2A3039]',
    swatch: '#121417',
    isDark: true,
  },
  'tokyo-night': {
    id: 'tokyo-night',
    label: 'Tokyo Night',
    bg: 'bg-[#1A1B26]',
    surface: 'bg-[#24283B]',
    text: 'text-[#C0CAF5]',
    muted: 'text-[#8994C2]',
    border: 'border-[#3B4261]',
    swatch: '#1A1B26',
    isDark: true,
  },
  amoled: {
    id: 'amoled',
    label: 'True Black (OLED)',
    bg: 'bg-black',
    surface: 'bg-[#0C0C0E]',
    text: 'text-[#EBEBEB]',
    muted: 'text-[#8F8F96]',
    border: 'border-[#222227]',
    swatch: '#000000',
    isDark: true,
  },
  'high-contrast': {
    id: 'high-contrast',
    label: 'High Contrast',
    bg: 'bg-[#050505]',
    surface: 'bg-[#121212]',
    text: 'text-white',
    muted: 'text-[#CBD5E1]',
    border: 'border-white/30',
    swatch: '#1E293B',
    isDark: true,
  },
};

export interface FontOption {
  id: ReaderFontFamily;
  label: string;
  category: string;
  cssClass: string;
}

export const FONT_OPTIONS: FontOption[] = [
  {id: 'serif', label: 'Newsreader Serif', category: 'Editorial', cssClass: 'font-reader-serif'},
  {id: 'literary', label: 'Literata Book', category: 'Fiction & EPUB', cssClass: 'font-reader-literary'},
  {id: 'garamond', label: 'EB Garamond', category: 'Classical Print', cssClass: 'font-reader-garamond'},
  {id: 'merriweather', label: 'Merriweather', category: 'Long-Form', cssClass: 'font-reader-merriweather'},
  {id: 'sans', label: 'Inter Clean', category: 'Technical', cssClass: 'font-reader-sans'},
  {id: 'humanist', label: 'Humanist Sans', category: 'Reference', cssClass: 'font-reader-humanist'},
  {id: 'accessible', label: 'Lexend Accessible', category: 'Dyslexia Friendly', cssClass: 'font-reader-accessible'},
  {id: 'mono', label: 'JetBrains Mono', category: 'Code & Specs', cssClass: 'font-reader-mono'},
];

export function getReaderFontClass(fontFamily: ReaderFontFamily): string {
  const match = FONT_OPTIONS.find((f) => f.id === fontFamily);
  return match ? match.cssClass : 'font-reader-serif';
}
