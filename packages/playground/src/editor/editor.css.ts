import { globalStyle, style } from '@vanilla-extract/css';
import { theme } from '../styles/theme.css';

export const editor = style({
  height: '100%',
  minHeight: 0,
  overflow: 'hidden'
});

globalStyle(`${editor} .cm-editor`, {
  height: '100%',
  background: theme.color.background,
  color: theme.color.text,
  fontSize: 14
});

globalStyle(`${editor} .cm-scroller`, {
  fontFamily: theme.font.code,
  lineHeight: 1.6
});

globalStyle(`${editor} .cm-gutters`, {
  background: theme.color.surface,
  borderRight: `1px solid ${theme.color.border}`,
  color: theme.color.muted
});

globalStyle(`${editor} .cm-activeLine, ${editor} .cm-activeLineGutter`, {
  background: `color-mix(in srgb, ${theme.color.surface} 70%, transparent)`
});

globalStyle(`${editor} .cm-cursor`, {
  borderLeftColor: theme.color.text
});

globalStyle(`${editor} .cm-selectionBackground, ${editor} .cm-content ::selection`, {
  background: `color-mix(in srgb, ${theme.brand.primary} 25%, transparent) !important`
});

globalStyle(`${editor} .cm-tooltip`, {
  background: theme.color.surface,
  border: `1px solid ${theme.color.border}`,
  color: theme.color.text
});
