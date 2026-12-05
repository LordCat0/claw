import { style } from '@vanilla-extract/css';
import { theme } from '../../styles/theme.css';

export const field = style({
  maxWidth: '100%',
  overflowWrap: 'anywhere',
  padding: '10px 14px',
  borderRadius: 4,
  background: theme.color.surface,
  color: theme.color.text,
  fontSize: '0.875rem',
  display: 'flex',
  gap: 8,
  alignItems: 'center'
});

export const icon = style({
  cursor: 'pointer',
  flexShrink: 0,
  marginInlineStart: 'auto'
});
