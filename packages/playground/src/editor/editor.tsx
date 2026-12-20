import { useEffect, useRef } from 'preact/hooks';
import { basicSetup } from 'codemirror';
import { EditorView, keymap } from '@codemirror/view';
import { EditorState } from '@codemirror/state';
import { indentUnit, syntaxHighlighting } from '@codemirror/language';
import { lintGutter, setDiagnostics } from '@codemirror/lint';
import { indentWithTab } from '@codemirror/commands';
import { claw } from './claw-language.ts';
import { clawHighlight } from './highlight.ts';
import { toDiagnostics } from './diagnostics.ts';
import type { Problem } from '../compile/protocol.ts';
import * as styles from './editor.css';

interface EditorProps {
  loaded: {
    code: string;
  };
  problems: Problem[];
  onChange: (code: string) => void;
  onRun: () => void;
}

export default function Editor (props: EditorProps) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView>(null);
  const handlers = useRef(props);
  handlers.current = props;

  // build the editor once, then just feed it updates
  useEffect(() => {
    const editor = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: props.loaded.code,
        extensions: [
          basicSetup,
          claw,
          syntaxHighlighting(clawHighlight),
          indentUnit.of('  '),
          lintGutter(),
          keymap.of([
            {
              key: 'Mod-Enter',
              preventDefault: true,
              run: () => {
                handlers.current.onRun();

                return true;
              }
            },
            indentWithTab
          ]),
          EditorView.updateListener.of(update => {
            if (update.docChanged) {
              handlers.current.onChange(update.state.doc.toString());
            }
          }),
          EditorView.contentAttributes.of({
            'aria-label': 'Claw code'
          })
        ]
      })
    });
    view.current = editor;

    return () => editor.destroy();
  }, []);

  // only swap the document when new code gets loaded from outside (like examples)
  // syncing on every keystroke lets stale code fight fast typing forever
  useEffect(() => {
    const editor = view.current;
    const { code } = props.loaded;

    if (editor && editor.state.doc.toString() !== code) {
      editor.dispatch({
        changes: {
          from: 0,
          to: editor.state.doc.length,
          insert: code
        }
      });
    }
  }, [props.loaded]);

  useEffect(() => {
    const editor = view.current;

    if (editor) {
      editor.dispatch(setDiagnostics(editor.state, toDiagnostics(props.problems, editor.state.doc)));
    }
  }, [props.problems]);

  return <div ref={host} className={styles.editor} />;
}
