import { globalStyle } from '@vanilla-extract/css';
import { theme } from './theme.css';

globalStyle('*, *::before, *::after', {
  boxSizing: 'border-box'
});

globalStyle('html, body, #app', {
  height: '100%'
});

globalStyle('body', {
  margin: 0,
  minWidth: 320,
  background: theme.color.background,
  color: theme.color.text,
  fontFamily: theme.font.body
});

globalStyle('button, input, select', {
  font: 'inherit'
});

globalStyle('button', {
  cursor: 'pointer'
});

globalStyle('a:focus-visible, button:focus-visible, select:focus-visible', {
  outline: `2px solid ${theme.brand.primary}`,
  outlineOffset: 2
});
