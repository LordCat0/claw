import { style } from '@vanilla-extract/css';
import { theme } from './styles/theme.css';

export const page = style({
  display: 'flex',
  flexDirection: 'column',
  height: '100dvh'
});

export const header = style({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: 16,
  padding: '8px 16px',
  borderTop: `4px solid ${theme.brand.primary}`,
  borderBottom: `1px solid ${theme.color.border}`
});

export const home = style({
  display: 'flex',
  alignItems: 'center',
  gap: 10,
  color: theme.color.text,
  textDecoration: 'none'
});

export const title = style({
  fontSize: '1.125rem',
  fontWeight: 700
});

export const subtitle = style({
  color: theme.color.muted,
  fontWeight: 400
});

export const controls = style({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: 12,
  marginLeft: 'auto'
});

export const field = style({
  display: 'flex',
  alignItems: 'center',
  gap: 6
});

export const label = style({
  color: theme.color.muted,
  fontSize: '0.875rem'
});

export const select = style({
  height: 36,
  padding: '0 8px',
  border: `1px solid ${theme.color.border}`,
  borderRadius: 4,
  background: theme.color.background,
  color: theme.color.text
});

export const button = style({
  display: 'inline-flex',
  alignItems: 'center',
  height: 36,
  padding: '0 14px',
  border: `1px solid ${theme.color.border}`,
  borderRadius: 4,
  background: theme.color.background,
  color: theme.color.text,
  fontWeight: 600,
  textDecoration: 'none',
  ':hover': {
    background: theme.color.surface
  }
});

export const link = style({
  color: theme.color.text,
  fontWeight: 600,
  ':hover': {
    color: theme.brand.primary
  }
});

export const main = style({
  display: 'grid',
  gridTemplateColumns: `minmax(0, 1fr) auto min(var(--output-width, 42vw), calc(100vw - 281px))`,
  flex: 1,
  minHeight: 0,
  '@media': {
    '(max-width: 860px)': {
      gridTemplateColumns: '1fr',
      gridTemplateRows: 'minmax(320px, 55vh) auto',
      overflowY: 'auto'
    }
  }
});

export const editorPane = style({
  minWidth: 0,
  minHeight: 0,
  '@media': {
    '(max-width: 860px)': {
      borderBottom: `1px solid ${theme.color.border}`
    }
  }
});
