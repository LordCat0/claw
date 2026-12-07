import { globalStyle, style } from '@vanilla-extract/css';
import { theme } from '../../styles/theme.css';

export const highlightedCode = style({});

globalStyle(`${highlightedCode} .comment`, {
  color: theme.color.muted
});

globalStyle(`${highlightedCode} :is(.keyword, .boolean, .null, .tag, .atrule)`, {
  color: 'light-dark(#0000C0, #569CD6)'
});

globalStyle(`${highlightedCode} :is(.string, .attr-value, .url)`, {
  color: 'light-dark(#A31515, #CE9178)'
});

globalStyle(`${highlightedCode} .number`, {
  color: 'light-dark(#08774F, #B5CEA8)'
});

globalStyle(`${highlightedCode} :is(.type, .class-name)`, {
  color: 'light-dark(#166C85, #4EC9B0)'
});

globalStyle(`${highlightedCode} :is(.function, .selector)`, {
  color: 'light-dark(#795E26, #DCDCAA)'
});

globalStyle(`${highlightedCode} .operator`, {
  color: 'light-dark(#000000, #D4D4D4)'
});

globalStyle(`${highlightedCode} .punctuation`, {
  color: 'light-dark(#0451A5, #D4D4D4)'
});

globalStyle(`${highlightedCode} :is(.variable, .string-property, .property, .attr-name)`, {
  color: 'light-dark(#08774F, #9CDCFE)'
});
