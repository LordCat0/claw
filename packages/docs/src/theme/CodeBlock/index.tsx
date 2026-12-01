import { useEffect, useRef, type ReactNode } from "react";
import OriginalCodeBlock from "@theme-original/CodeBlock";
import type { Props } from "@theme/CodeBlock";

function ScratchBlock({ children }: Props) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const element = ref.current;

    import("@turbowarp/scratchblocks").then(({ default: scratchblocks }) => {
      const options = {
        style: "scratch3",
        languages: ["en"],
        scale: 1,
      };
      const blocks = scratchblocks.parse(String(children), options);
      const svg = scratchblocks.render(blocks, options);

      scratchblocks.replace(element, svg, blocks, options);
    });
  }, [children]);

  return <div ref={ref} style={{ background: "transparent" }} />;
}

export default function CodeBlock(props: Props): ReactNode {
  if (props.language === "scratch" || props.className === "language-scratch") {
    return <ScratchBlock {...props} />;
  }

  return <OriginalCodeBlock {...props} />;
}
