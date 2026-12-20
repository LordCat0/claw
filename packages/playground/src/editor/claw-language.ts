import grammar from '../../../vscode-ext/syntaxes/claw.tmLanguage.json';
import { textMateLanguage, type Grammar } from './textmate.ts';

// same colors as the vscode extension, since it's literally the same grammar
export const claw = textMateLanguage(grammar as Grammar);
