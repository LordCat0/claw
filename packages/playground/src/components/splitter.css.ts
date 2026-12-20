import { style } from '@vanilla-extract/css';
import { theme } from '../styles/theme.css';

export const splitter = style({
  position: 'relative',
  width: 1,
  zIndex: 1,
  cursor: 'col-resize',
  touchAction: 'none',
  background: theme.color.border,
  ':hover': {
    background: theme.brand.primary
  },
  ':focus-visible': {
    outline: 'none',
    background: theme.brand.primary
  },
  // a skinny line, but a chubbier invisible grab zone so it's still easy to catch
  '::before': {
    content: '""',
    position: 'absolute',
    inset: '0 -4px'
  },
  '@media': {
    '(max-width: 860px)': {
      display: 'none'
    }
  }
});
