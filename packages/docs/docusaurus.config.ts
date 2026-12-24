import type { Config } from "@docusaurus/types";
import type * as Preset from "@docusaurus/preset-classic";
import { themes } from "prism-react-renderer";

const baseUrl = process.env.DOCS_BASE_URL || "/docs/";

// the playground lives next to the docs, not inside them
const playgroundUrl = baseUrl.replace(/docs\/$/, "playground/");

const config: Config = {
  title: "Claw",
  favicon: "claw.svg",
  url: process.env.DOCS_URL || "https://example.com",
  baseUrl,
  presets: [
    [
      "classic",
      {
        blog: false,
        docs: {
          routeBasePath: "/",
          sidebarPath: "./sidebars.ts",
        },
        theme: {
          customCss: "./src/css/custom.css",
        },
      } satisfies Preset.Options,
    ],
  ],
  themeConfig: {
    colorMode: {
      respectPrefersColorScheme: true,
    },
    prism: {
      theme: themes.vsLight,
      darkTheme: themes.vsDark,
    },
    navbar: {
      title: "Claw Documentation",
      logo: {
        alt: "Claw",
        src: "claw.svg",
      },
      items: [
        {
          type: 'docSidebar',
          sidebarId: 'packages',
          label: 'Package development',
          position: 'left',
        },
        {
          type: "html",
          position: "right",
          value: `<a class="navbar__item navbar__link" href="${playgroundUrl}">Playground</a>`,
        },
      ],
    },
  } satisfies Preset.ThemeConfig,
};

export default config;
