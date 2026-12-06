import { ClerkProvider, type ClerkProviderProps } from '@clerk/react';
import { QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createOrUpdateBrowserConditionStore,
  getTranslationsSnapshot,
  GTProvider,
  initializeGTSPA,
  useLocale
} from 'gt-react';
import { render } from 'preact';
import { useEffect } from 'preact/hooks';
import Router, { Route } from 'preact-router';
import gtConfig from '../gt.config.json';
import { env } from './config';
import Home from './pages/home';
import NotFound from './pages/not-found';
import Package from './pages/package';
import Profile from './pages/profile';
import Search from './pages/search';
import { theme } from './styles/theme.css';
import './styles/global.css';

const clerkLocalizations: Partial<Record<string, () => Promise<ClerkProviderProps['localization']>>> = {
  'es': () => import('@clerk/localizations/es-ES').then(module => module.esES),
  'fr': () => import('@clerk/localizations/fr-FR').then(module => module.frFR),
  'de': () => import('@clerk/localizations/de-DE').then(module => module.deDE),
  'pt-BR': () => import('@clerk/localizations/pt-BR').then(module => module.ptBR),
  'ja': () => import('@clerk/localizations/ja-JP').then(module => module.jaJP),
  'zh-CN': () => import('@clerk/localizations/zh-CN').then(module => module.zhCN)
};

await initializeGTSPA({
  ...gtConfig,
  projectId: env.GTProjectId,
  devApiKey: env.GTDevApiKey
});

const locale = createOrUpdateBrowserConditionStore({}).getLocale();
const [translations, clerkLocalization] = await Promise.all([
  getTranslationsSnapshot(locale),
  clerkLocalizations[locale]?.()
]);

const queryClient = new QueryClient({
  queryCache: new QueryCache({
    onError: (error, query) => {
      console.error('Request failed', query.queryKey, error);
    }
  })
});

function DocumentLanguage() {
  const activeLocale = useLocale();

  useEffect(() => {
    document.documentElement.lang = activeLocale;
  }, [activeLocale]);

  return null;
}

render(
  <GTProvider locale={locale} translations={translations}>
    <DocumentLanguage />
    <ClerkProvider
      publishableKey={env.clerkPublishableKey}
      localization={clerkLocalization}
      appearance={{
        variables: {
          colorPrimary: theme.brand.primary,
          colorPrimaryForeground: '#FFFFFF',
          colorBackground: theme.color.background,
          colorForeground: theme.color.text,
          colorMuted: theme.color.surface,
          colorMutedForeground: theme.color.muted,
          colorNeutral: theme.color.text,
          colorBorder: theme.color.border,
          colorRing: theme.brand.primary,
          fontFamily: 'Arial, Helvetica, sans-serif',
          borderRadius: '0'
        },
        elements: {
          card: {
            border: `1px solid ${theme.color.border}`,
            boxShadow: 'none'
          },
          footer: {
            background: theme.color.surface
          },
          formFieldInput: {
            background: theme.color.surface,
            color: theme.color.text
          },
          formButtonPrimary: {
            fontWeight: 600,
            ':hover': {
              background: theme.brand.secondary
            }
          }
        }
      }}
    >
      <QueryClientProvider client={queryClient}>
        <Router>
          <Route path="/" component={Home} />
          <Route path="/search" component={Search} />
          <Route path="/package/:name" component={Package} />
          <Route path="/profile/:id" component={Profile} />
          <Route default component={NotFound} />
        </Router>
      </QueryClientProvider>
    </ClerkProvider>
  </GTProvider>,
  document.getElementById('app')!
);
