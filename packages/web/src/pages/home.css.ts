import { style } from '@vanilla-extract/css';
import { theme } from '../styles/theme.css';

export const page = style({
  display: 'flex',
  flexDirection: 'column',
  minHeight: '100dvh'
});

export const main = style({
  display: 'grid',
  flex: 1,
  alignContent: 'center',
  justifyItems: 'center',
  gap: 16,
  padding: '48px 20px',
  textAlign: 'center'
});

export const logo = style({
  width: 88
});

export const heading = style({
  margin: 0,
  fontSize: 'clamp(3rem, 10vw, 5rem)',
  lineHeight: 1,
  letterSpacing: '-0.04em'
});

export const description = style({
  maxWidth: '36ch',
  margin: 0,
  color: theme.color.muted,
  fontSize: '1.25rem',
  lineHeight: 1.5
});

export const links = style({
  display: 'flex',
  flexWrap: 'wrap',
  justifyContent: 'center',
  gap: 12,
  marginTop: 8
});

export const link = style({
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  minHeight: 44,
  padding: '8px 16px',
  border: `1px solid ${theme.color.border}`,
  borderRadius: 4,
  color: theme.color.text,
  fontWeight: 600,
  textDecoration: 'none',
  ':hover': {
    background: theme.color.surface
  }
});

export const browse = style([link, {
  borderColor: 'transparent',
  background: theme.brand.primary,
  color: '#FFFFFF',
  ':hover': {
    background: theme.brand.secondary
  }
}]);

export const command = style({
  padding: '10px 14px',
  borderRadius: 4,
  background: theme.color.surface,
  color: theme.color.text,
  fontSize: '0.875rem'
});

export const installation = style({
  display: 'flex',
  alignItems: 'center'
});