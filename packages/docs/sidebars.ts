import type { SidebarsConfig } from "@docusaurus/plugin-content-docs";

const sidebars: SidebarsConfig = {
  sidebars: [
    'intro',
    {
      type: 'category',
      label: 'Getting started',
      collapsed: false,
      items: [
        'getting-started/installation',
        'getting-started/your-first-project',
        'getting-started/running-your-project',
        'getting-started/packages'
      ]
    },
    {
      type: 'category',
      label: 'Language',
      collapsed: false,
      items: [
        'language/comments',
        'language/variables',
        'language/functions',
        'language/globals',
        'language/loops',
        'language/structs',
        'language/enums',
        'language/types',
        'language/errors',
        'language/modules'
      ]
    },
  ],
  packages: [
    {
      type: 'doc',
      id: 'developing-packages/intro'
    },
    {
      type: 'doc',
      id: 'developing-packages/trying-it-out'
    },
    {
      type: 'doc',
      id: 'developing-packages/testing'
    },
    {
      type: 'doc',
      id: 'developing-packages/configuration'
    },
    {
      type: 'doc',
      id: 'developing-packages/dependencies'
    },
    {
      type: 'doc',
      id: 'developing-packages/versioning'
    },
    {
      type: 'doc',
      id: 'developing-packages/ignoring-files'
    },
    {
      type: 'doc',
      id: 'developing-packages/publishing'
    }
  ],
};

export default sidebars;
