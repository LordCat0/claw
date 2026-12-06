import { globalStyle, style } from '@vanilla-extract/css';
import { theme } from '../../styles/theme.css';

export const trigger = style({
  marginTop: 20,
  padding: 0,
  border: 0,
  background: 'transparent',
  color: theme.color.muted,
  fontSize: 14,
  textDecoration: 'underline',
  ':hover': {
    color: theme.color.text
  }
});

export const backdrop = style({
  position: 'fixed',
  inset: 0,
  zIndex: 110,
  background: 'rgb(0 0 0 / 45%)'
});

export const popup = style({
  position: 'fixed',
  top: '50%',
  left: '50%',
  transform: 'translate(-50%, -50%)',
  zIndex: 111,
  width: 'min(440px, calc(100% - 32px))',
  maxHeight: 'calc(100dvh - 32px)',
  overflowY: 'auto',
  padding: 24,
  border: `1px solid ${theme.color.border}`,
  borderRadius: 4,
  background: theme.color.background,
  boxShadow: '0 8px 24px rgb(0 0 0 / 16%)'
});

export const title = style({
  margin: '0 0 20px',
  fontSize: 20,
  overflowWrap: 'anywhere'
});

export const form = style({
  display: 'grid',
  gap: 16
});

globalStyle(`${form} p`, {
  margin: 0,
  fontSize: 14
});

export const field = style({
  display: 'grid',
  gap: 8,
  fontSize: 14
});

globalStyle(`${field} :is(select, textarea)`, {
  minWidth: 0,
  padding: 8,
  border: `1px solid ${theme.color.border}`,
  borderRadius: 4,
  background: theme.color.surface,
  color: theme.color.text,
  font: 'inherit'
});

globalStyle(`${field} :is(select, textarea):focus-visible`, {
  outline: `2px solid ${theme.brand.primary}`,
  outlineOffset: 2
});

globalStyle(`${field} textarea`, { resize: 'vertical' });

export const actions = style({
  display: 'flex',
  justifyContent: 'flex-end',
  gap: 8
});

export const button = style({
  minHeight: 40,
  padding: '0 16px',
  border: `1px solid ${theme.color.border}`,
  borderRadius: 4,
  background: theme.color.surface,
  color: theme.color.text,
  ':hover': {
    borderColor: theme.brand.primary
  }
});

export const submit = style([button, {
  background: theme.brand.primary,
  border: 'none',
  color: '#FFFFFF',
  ':disabled': {
    cursor: 'default',
    opacity: 0.6
  }
}]);
