import type { Config } from "@docusaurus/types";
import type * as Preset from "@docusaurus/preset-classic";
import { themes } from "prism-react-renderer";

const config: Config = {
  title: "Claw",
  favicon: "claw.svg",
  url: process.env.DOCS_URL || "https://example.com",
  baseUrl: process.env.DOCS_BASE_URL || "/docs/",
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
    },
  } satisfies Preset.ThemeConfig,
};

export default config;
