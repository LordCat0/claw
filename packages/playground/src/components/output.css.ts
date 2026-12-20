import { globalStyle, style } from '@vanilla-extract/css';
import { theme } from '../styles/theme.css';

export const output = style({
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'stretch',
  gap: 8,
  minWidth: 0,
  minHeight: 0,
  padding: 8,
  overflowY: 'auto',
  background: theme.color.surface,
  '@media': {
    '(min-width: 861px)': {
      containerType: 'size'
    }
  }
});

// the pane scrolls, so nothing inside it should get squished
globalStyle(`${output} > *`, {
  flexShrink: 0,
  width: '100%',
  // as wide as the panel, unless that makes the stage taller than the panel
  maxWidth: 'calc((100cqh - 66px) * 4 / 3)',
  marginInline: 'auto'
});

export const toolbar = style({
  display: 'flex',
  alignItems: 'center',
  gap: 4,
  minHeight: 40
});

// sized and colored exactly like a packaged project's controls
export const control = style({
  width: '2rem',
  height: '2rem',
  padding: '0.375rem',
  border: 0,
  borderRadius: 4,
  background: 'transparent',
  userSelect: 'none',
  ':hover': {
    background: '#ff4c4c26'
  },
  ':focus-visible': {
    outline: `2px solid ${theme.color.text}`,
    outlineOffset: 0
  }
});

export const controlActive = style([control, {
  background: '#ff4c4c59',
  ':hover': {
    background: '#ff4c4c59'
  }
}]);

globalStyle(`${control} svg`, {
  display: 'block',
  width: '100%',
  height: '100%'
});

export const status = style({
  marginLeft: 8,
  color: theme.color.error,
  fontSize: '0.875rem',
  fontWeight: 600
});

export const download = style({
  minHeight: 40,
  marginLeft: 'auto',
  padding: '0 14px',
  border: 0,
  borderRadius: 4,
  background: theme.brand.primary,
  color: '#FFFFFF',
  fontWeight: 600,
  ':hover': {
    background: theme.brand.secondary
  },
  ':disabled': {
    opacity: 0.5,
    cursor: 'not-allowed'
  }
});

export const stageFrame = style({
  aspectRatio: '4 / 3',
  border: `1px solid ${theme.color.border}`,
  borderRadius: 4,
  overflow: 'hidden',
  background: '#FFFFFF'
});

export const stage = style({
  width: '100%',
  height: '100%'
});

export const problems = style({
  display: 'grid',
  gap: 6,
  margin: 0,
  padding: 0,
  listStyle: 'none'
});

export const problem = style({
  padding: '8px 12px',
  borderLeft: `3px solid ${theme.color.error}`,
  background: theme.color.background,
  fontFamily: theme.font.code,
  fontSize: '0.8125rem',
  lineHeight: 1.5,
  overflowWrap: 'anywhere'
});

export const warning = style([problem, {
  borderLeftColor: '#D99A00'
}]);

export const location = style({
  marginRight: 8,
  color: theme.color.error,
  fontWeight: 700
});

// lists get a little grab corner, like a window that's been to the gym
globalStyle(`${stage} .sc-monitor-root[data-opcode="data_listcontents"]`, {
  resize: 'both',
  minWidth: 80,
  minHeight: 80
});
