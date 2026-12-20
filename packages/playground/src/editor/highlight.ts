import { HighlightStyle } from '@codemirror/language';
import { tags } from '@lezer/highlight';
import { theme } from '../styles/theme.css';

// colors come from css variables, so dark mode just works
export const clawHighlight = HighlightStyle.define([
  {
    tag: tags.comment,
    color: theme.syntax.comment,
    fontStyle: 'italic'
  },
  {
    tag: tags.definitionKeyword,
    color: theme.syntax.keyword
  },
  {
    tag: tags.controlKeyword,
    color: theme.syntax.control
  },
  {
    tag: [tags.string, tags.escape],
    color: theme.syntax.string
  },
  {
    tag: [tags.number, tags.bool],
    color: theme.syntax.number
  },
  {
    tag: tags.function(tags.variableName),
    color: theme.syntax.func
  },
  {
    tag: tags.typeName,
    color: theme.syntax.type
  },
  {
    tag: tags.propertyName,
    color: theme.syntax.property
  },
  {
    tag: [tags.variableName, tags.local(tags.variableName)],
    color: theme.syntax.variable
  },
  {
    tag: [tags.operator, tags.punctuation],
    color: theme.color.muted
  }
]);
