import { assignVars, createGlobalTheme, globalStyle } from '@vanilla-extract/css';

// same palette as the registry site so the two feel like siblings

export const lightColors = {
  background: '#FFFFFF',
  surface: '#F4F4F4',
  text: '#161616',
  muted: '#666666',
  border: '#DEDEDE',
  error: '#BE1931',
  success: '#1E7A46'
};

export const darkColors = {
  background: '#161616',
  surface: '#222222',
  text: '#F5F5F5',
  muted: '#ABABAB',
  border: '#3A3A3A',
  error: '#FF6B7D',
  success: '#5CD18C'
};

export const lightSyntax = {
  comment: '#6A737D',
  keyword: '#BE1931',
  control: '#8A3FD1',
  string: '#1E7A46',
  number: '#0B61A4',
  func: '#8A5A00',
  type: '#0E7C86',
  property: '#1F4E8C',
  variable: '#161616'
};

export const darkSyntax = {
  comment: '#8B949E',
  keyword: '#FF7B8A',
  control: '#C792EA',
  string: '#7EE2A8',
  number: '#79C0FF',
  func: '#FFCB6B',
  type: '#56D4DD',
  property: '#9CDCFE',
  variable: '#F5F5F5'
};

export const theme = createGlobalTheme(':root', {
  brand: {
    primary: '#DD2E44',
    secondary: '#BE1931'
  },
  color: lightColors,
  syntax: lightSyntax,
  font: {
    body: 'Arial, Helvetica, sans-serif',
    code: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'
  }
});

globalStyle(':root', {
  colorScheme: 'light',
  '@media': {
    '(prefers-color-scheme: dark)': {
      colorScheme: 'dark',
      vars: {
        ...assignVars(theme.color, darkColors),
        ...assignVars(theme.syntax, darkSyntax)
      }
    }
  }
});
