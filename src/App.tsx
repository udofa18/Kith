import { BrowserRouter as Router, Routes, Route, Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import { auth, db } from './firebase';
import { doc, getDoc, onSnapshot } from 'firebase/firestore';
import { Toaster } from 'react-hot-toast';
import { reminderService } from './services/reminderService';
import { VoiceProvider, useVoice } from './contexts/VoiceContext';
import { CallProvider } from './contexts/CallContext';
import PersistentVoiceOverlay from './components/PersistentVoiceOverlay';
import VoiceAudio from './components/VoiceAudio';
import CallInterface from './components/call/CallInterface';
import { LoadingBot } from './components/loading/LoadingBot';
import { LiveKitRoom } from '@livekit/components-react';
import { unlockAudio } from './lib/sounds';
import { applyNotificationPreferences, clearNotificationPreferences } from './lib/notificationPreferences';
import { prefetchFeedExperienceData } from './lib/queryClient';
import { applyAppearance, normalizeSettings } from './features/settings/preferences';
import { canSeeChallenges, isAdminUser } from './lib/features';

// Pages
import LandingPage from './pages/LandingPage';
import ResetPasswordPage from './pages/ResetPasswordPage';
import VerifyEmailPage from './pages/VerifyEmailPage';
import CommunitiesPage from './pages/CommunitiesPage';
import CreatorsPage from './pages/CreatorsPage';
import HelpPage from './pages/HelpPage';
import PublicEventsPage from './pages/PublicEventsPage';
import PublicMarketplacePage from './pages/PublicMarketplacePage';
import PublicJournalPage from './pages/PublicJournalPage';
import MarketplacePage from './pages/MarketplacePage';
import ProductPage from './pages/ProductPage';
import CreatorProfile from './pages/CreatorProfile';
import CreatorShop from './pages/CreatorShop';
import ProductEditor from './pages/ProductEditor';
import Onboarding from './pages/Onboarding';
import LibraryPage from './pages/LibraryPage';
import ReaderPage from './pages/ReaderPage';
import BillingPage from './pages/BillingPage';
import SocialFeed from './pages/SocialFeed';
import PostDetails from './pages/PostDetails';
import Challenges from './pages/Challenges';
import ChallengeDetails from './pages/ChallengeDetails';
import ChallengeSubmissions from './pages/ChallengeSubmissions';
import CreateChallenge from './pages/CreateChallenge';
import EventsPage from './pages/EventsPage';
import EventDetails from './pages/EventDetails';
import LiveSession from './pages/LiveSession';
import LiveConsole from './pages/LiveConsole';
import SettingsPage from './pages/SettingsPage';
import AuthPage from './pages/AuthPage';
import ArticleWrite from './pages/ArticleWrite';
import ArticleView from './pages/ArticleView';
import ArticlesPage from './pages/ArticlesPage';
import AdminPage from './pages/AdminPage';
import DesignSystemPage from './pages/DesignSystemPage';
import StudioLayout from './pages/studio/StudioLayout';
import StudioOverview from './pages/studio/StudioOverview';
import StudioProducts from './pages/studio/StudioProducts';
import StudioOrders from './pages/studio/StudioOrders';
import StudioCustomers from './pages/studio/StudioCustomers';
import StudioXpHistory from './pages/studio/StudioXpHistory';
import StudioPayouts from './pages/studio/StudioPayouts';
import StudioSettings from './pages/studio/StudioSettings';
import LovePagesPage from './pages/love/LovePagesPage';
import LovePageEditor from './pages/love/LovePageEditor';
import LovePageView from './pages/love/LovePageView';
import BachsCheckout from './features/checkout/BachsCheckout';

// Components
import AppSidebar from './components/AppSidebar';
import MobileNav from './components/MobileNav';
import ComposeFab from './components/ComposeDialog';
import PublicShell from './components/public/PublicShell';

import { LiveSessionProvider, useLiveSession } from './contexts/LiveSessionContext';
import { CurrentUserProvider } from './contexts/CurrentUserContext';
import { PostQueueProvider } from './features/compose/PostQueueContext';
import PostQueueToast from './features/compose/PostQueueToast';
import { LiveStatusProvider } from './contexts/LiveStatusContext';
import FloatingLiveSession from './components/live/FloatingLiveSession';
import LiveSessionModalHost from './components/live/LiveSessionModalHost';

import LiveSessionWrapper from './LiveSessionWrapper';
import { usePresence } from './features/messages/usePresence';
import { useNotificationStream } from './hooks/useNotificationStream';
import EmailVerificationBanner from './components/EmailVerificationBanner';
import { notifyVerificationChanged } from './features/auth/verification';

function CommunityRedirect() {
  const { communityId } = useParams();
  return <Navigate to={`/feed?view=community&id=${communityId}`} replace />;
}

function JoinRedirect() {
  const { inviteCode } = useParams();
  return <Navigate to={`/feed?invite=${inviteCode}`} replace />;
}

function ProductRedirect() {
  const { id } = useParams();
  return <Navigate to={`/products/${id}`} replace />;
}

/** Old `/edit/:id` links open the listing in the studio editor. */
function LegacyEditRedirect() {
  const { id = '' } = useParams();
  return <Navigate to={`/studio/products/${id}/edit`} replace />;
}

function RequireAuth({ user, children }: { user: any, children: ReactElement }) {
  const location = useLocation();
  return user ? children : <Navigate to="/login" state={{ from: location }} replace />;
}

function useMediaQuery(query: string) {
  const [matches, setMatches] = useState(() =>
    typeof window === 'undefined' ? false : window.matchMedia(query).matches,
  );

  useEffect(() => {
    const media = window.matchMedia(query);
    const onChange = () => setMatches(media.matches);
    onChange();
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, [query]);

  return matches;
}

function AppRoutes({ user, onboardingRequired }: { user: any, onboardingRequired: boolean }) {
  const location = useLocation();
  const isOnboardingPath = location.pathname === '/onboarding';
  const isResetPasswordPath = location.pathname === '/reset-password';
  const isVerifyEmailPath = location.pathname === '/verify-email';
  // A buyer who is already mid-payment must be able to finish at checkout.
  const isCheckoutPath = location.pathname.startsWith('/checkout/');

  // Signed-in users finish onboarding before anything else, and can't revisit it afterwards.
  // A password-reset, email-verification or checkout link still works while signed in.
  if (
    user &&
    onboardingRequired &&
    !isOnboardingPath &&
    !isResetPasswordPath &&
    !isVerifyEmailPath &&
    !isCheckoutPath
  ) {
    return <Navigate to="/onboarding" replace />;
  }
  if (user && !onboardingRequired && isOnboardingPath) {
    return <Navigate to="/feed" replace />;
  }

  // Send signed-in users back to where they were headed before login.
  if (user && location.pathname === '/login') {
    const from = (location.state as { from?: Location } | null)?.from?.pathname;
    return <Navigate to={from && from !== '/login' ? from : '/feed'} replace />;
  }

  const isAdmin = isAdminUser(user);
  const priv = (element: ReactElement) => <RequireAuth user={user}>{element}</RequireAuth>;
  // Challenges are unfinished, so they stay hidden from everyone except admins
  // who are previewing them. All entry points use the same flag.
  const challenge = (element: ReactElement) =>
    canSeeChallenges(user) ? element : <Navigate to={user ? '/feed' : '/'} replace />;

  return (
    <Routes>
      {/* Public site: always public, for guests and members alike */}
      <Route path="/" element={<LandingPage />} />
      <Route path="/login" element={<AuthPage />} />
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route path="/verify-email" element={<VerifyEmailPage />} />
      <Route path="/design-system" element={<DesignSystemPage />} />
      <Route path="/communities" element={<CommunitiesPage />} />
      <Route path="/events" element={<PublicEventsPage />} />
      <Route path="/marketplace" element={<PublicMarketplacePage />} />
      <Route path="/articles" element={<PublicJournalPage />} />
      <Route path="/creators" element={<CreatorsPage />} />
      <Route path="/help" element={<HelpPage />} />
      <Route path="/journal" element={<Navigate to="/articles" replace />} />
      <Route path="/explore" element={<Navigate to="/marketplace" replace />} />
      <Route path="/products/:id" element={<ProductPage />} />
      <Route path="/components/:id" element={<ProductRedirect />} />
      <Route path="/creators/:id" element={<CreatorProfile />} />
      <Route path="/creators/:id/shop" element={<CreatorShop />} />
      <Route path="/love/:id" element={<LovePageView />} />
      <Route path="/checkout/:orderId" element={<BachsCheckout />} />
      <Route path="/success" element={<Navigate to="/library" replace />} />
      <Route path="/feed" element={priv(<SocialFeed />)} />
      <Route path="/post/:id" element={priv(<PostDetails />)} />
      <Route path="/challenges" element={challenge(<Challenges />)} />
      <Route path="/challenges/:challengeId" element={challenge(<ChallengeDetails />)} />
      <Route path="/events/:eventId" element={<EventDetails />} />
      <Route path="/live/:eventId" element={<LiveSession />} />
      <Route path="/live/:eventId/console" element={<LiveConsole />} />
      <Route path="/article/:articleId" element={<ArticleView />} />
      <Route path="/community/:communityId" element={<CommunityRedirect />} />
      <Route path="/join/:inviteCode" element={<JoinRedirect />} />

      {/* App: the live product, signed-in only */}
      <Route path="/app" element={<Navigate to="/feed" replace />} />
      <Route path="/app/communities" element={<Navigate to="/feed?view=communities" replace />} />
      <Route path="/app/events" element={priv(<EventsPage />)} />
      <Route path="/app/marketplace" element={priv(<MarketplacePage />)} />
      <Route path="/app/journal" element={priv(<ArticlesPage />)} />

      {/* Signed-in only */}
      <Route path="/onboarding" element={priv(<Onboarding user={user} />)} />
      <Route path="/profile" element={priv(<Navigate to={`/creators/${user?.uid}`} replace />)} />
      <Route path="/create-challenge" element={challenge(priv(<CreateChallenge />))} />
      <Route path="/edit-challenge/:challengeId" element={challenge(priv(<CreateChallenge />))} />
      <Route path="/challenges/:challengeId/submissions" element={challenge(priv(<ChallengeSubmissions />))} />
      <Route path="/events/:eventId/live" element={priv(<LiveSession />)} />
      <Route path="/write" element={priv(<ArticleWrite />)} />
      <Route path="/write/:articleId" element={priv(<ArticleWrite />)} />
      <Route path="/upload" element={<Navigate to="/studio/products/new" replace />} />
      <Route path="/edit/:id" element={<LegacyEditRedirect />} />
      <Route path="/studio/products/new" element={priv(<ProductEditor />)} />
      <Route path="/studio/products/:id/edit" element={priv(<ProductEditor />)} />
      <Route path="/love" element={priv(<LovePagesPage />)} />
      <Route path="/love/new" element={priv(<LovePageEditor />)} />
      <Route path="/love/:id/edit" element={priv(<LovePageEditor />)} />
      <Route path="/studio" element={priv(<StudioLayout />)}>
        <Route index element={<StudioOverview />} />
        <Route path="products" element={<StudioProducts />} />
        <Route path="orders" element={<StudioOrders />} />
        <Route path="customers" element={<StudioCustomers />} />
        <Route path="xp" element={<StudioXpHistory />} />
        <Route path="payouts" element={<StudioPayouts />} />
        <Route path="settings" element={<StudioSettings />} />
      </Route>
      <Route path="/dashboard" element={<Navigate to="/studio" replace />} />
      <Route path="/library" element={priv(<LibraryPage />)} />
      <Route path="/read/:id" element={priv(<ReaderPage />)} />
      <Route path="/payouts" element={<Navigate to="/studio/payouts" replace />} />
      <Route path="/billing" element={priv(<BillingPage />)} />
      <Route path="/settings" element={priv(<SettingsPage />)} />
      <Route path="/admin" element={priv(isAdmin ? <AdminPage user={user} /> : <Navigate to="/feed" replace />)} />

      <Route path="*" element={<Navigate to={user ? '/feed' : '/'} replace />} />
    </Routes>
  );
}

function AppContent({ user, onboardingRequired }: { user: any, onboardingRequired: boolean }) {
  const location = useLocation();
  const navigate = useNavigate();
  const { activeSession, leaveVoice } = useVoice();
  const { session: liveSession } = useLiveSession();
  const isDesktop = useMediaQuery('(min-width: 768px)');
  useNotificationStream(user);
  
  const isLoginPage = location.pathname === '/login' || location.pathname === '/reset-password';
  const isOnboardingPage = location.pathname === '/onboarding';
  const isVerifyEmailPage = location.pathname === '/verify-email';
  const isLivePage = location.pathname.includes('/live');
  // The PDF reader owns the whole viewport: no sidebar, nav, banner or compose button.
  const isReaderPage = location.pathname.startsWith('/read/');
  // Kith's embedded checkout owns the whole viewport too.
  const isCheckoutPage = location.pathname.startsWith('/checkout/');

  // Marketing and discovery pages get the public header/footer. Detail pages
  // (an event, a product, an article, a creator) stay on the public surface too,
  // but keep their own back navigation instead of the full public chrome.
  const publicChromePaths = new Set([
    '/',
    '/communities',
    '/creators',
    '/help',
    '/events',
    '/marketplace',
    '/articles',
    '/journal',
  ]);
  const isPublicChrome = publicChromePaths.has(location.pathname);
  // A shared Send Love page is public, but the owner's hub and editor stay inside the app. The
  // lookahead excludes `/love/new`, and the editor's extra `/edit` segment never matches.
  const isPublicLovePage =
    /^\/love\/[^/]+\/?$/.test(location.pathname) && location.pathname.replace(/\/+$/, '') !== '/love/new';
  const isPublicSurface =
    isPublicChrome ||
    isPublicLovePage ||
    ['/events/', '/products/', '/article/', '/creators/'].some((prefix) =>
      location.pathname.startsWith(prefix),
    );
  const isCreatorSurface = location.pathname.startsWith('/creators/');

  // The app sidebar belongs to the signed-in product, never to discovery. A creator profile or
  // shop is part of the product once you are signed in, so it keeps the sidebar too.
  const showSidebar =
    (!isPublicSurface || (isCreatorSurface && !!user)) &&
    !isLoginPage &&
    !isVerifyEmailPage &&
    !isOnboardingPage &&
    !isLivePage &&
    !isReaderPage &&
    !isCheckoutPage;
  // Unverified members see a slim banner across the signed-in app (not on public or onboarding pages).
  const showVerificationBanner =
    !!user &&
    !isPublicSurface &&
    !isLoginPage &&
    !isVerifyEmailPage &&
    !isOnboardingPage &&
    !isLivePage &&
    !isReaderPage &&
    !isCheckoutPage;

  const queryParams = new URLSearchParams(location.search);
  // The community view keeps the open channel in the URL (?view=community&id=…&channelId=…).
  const currentCommunityId = queryParams.get('view') === 'community' ? queryParams.get('id') : null;
  const currentChannelId = queryParams.get('channelId');
  
  const isViewingVoiceChannel = activeSession && 
    currentCommunityId === activeSession.communityId && 
    currentChannelId === activeSession.channelId;

  const handleReturnToVoice = (communityId: string, channelId: string) => {
    navigate(`/feed?view=community&id=${communityId}&channelId=${channelId}`);
  };

  const mainContent = (
    <div className="app-shell flex flex-col md:flex-row bg-background overflow-hidden text-foreground">
      {showSidebar && isDesktop && <AppSidebar user={user} />}
      <main className="min-h-0 flex-1 overflow-hidden transition-all duration-300 relative">
        <div className="h-full overflow-y-auto custom-scrollbar">
          {showVerificationBanner && <EmailVerificationBanner />}
          {isPublicChrome ? (
            <PublicShell>
              <AppRoutes user={user} onboardingRequired={onboardingRequired} />
            </PublicShell>
          ) : (
            <AppRoutes user={user} onboardingRequired={onboardingRequired} />
          )}
        </div>
      </main>
      {showSidebar && !isDesktop && <MobileNav user={user} />}
      {activeSession && !isViewingVoiceChannel && !isReaderPage && (
        <PersistentVoiceOverlay onReturn={handleReturnToVoice} />
      )}
      {user && !onboardingRequired && showSidebar && (
        <ComposeFab hidden={!!activeSession && !isViewingVoiceChannel} />
      )}
    </div>
  );

  return (
    <LiveSessionWrapper>
      <LiveSessionModalHost />
      {/* A live session owns the root room, even while minimized on another
          page; never nest a voice room inside it. */}
      {user && activeSession && !isLivePage && !liveSession.isActive ? (
        <LiveKitRoom
          token={activeSession.token}
          serverUrl={activeSession.serverUrl}
          connect={true}
          audio={true}
          video={false}
          onDisconnected={leaveVoice}
        >
          {mainContent}
          <VoiceAudio />
        </LiveKitRoom>
      ) : mainContent}
    </LiveSessionWrapper>
  );
}

export default function App() {
  const [user, setUser] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [onboardingRequired, setOnboardingRequired] = useState(false);
  const prevUserRef = useRef<any>(null);
  const presence = user?.settings?.activity?.presence;
  const lastActive = user?.settings?.activity?.lastActive;
  usePresence(
    user?.uid,
    presence !== 'nobody' && presence !== 'me' && lastActive !== 'me' && lastActive !== 'nobody',
  );

  useEffect(() => {
    // Add audio unlock listeners
    window.addEventListener('click', unlockAudio);
    window.addEventListener('keydown', unlockAudio);

    let unsubscribeSnapshot: (() => void) | null = null;

    const unsubscribeAuth = onAuthStateChanged(auth, async (user) => {
      notifyVerificationChanged();
      if (user) {
        // Start reminders
        reminderService.start();
        prefetchFeedExperienceData(user.uid);

        // Set up real-time listener for the user document. Only re-render when
        // fields that affect the shell actually change, so a profile write
        // (e.g. impression count) doesn't tear down every auth.currentUser
        // dependency in the app.
        unsubscribeSnapshot = onSnapshot(doc(db, 'users', user.uid), (userDoc) => {
          const userData = userDoc.exists() ? userDoc.data() : null;
          const merged: any = userData ? { ...user, ...userData } : user;

          const prev = prevUserRef.current;
          const changed =
            !prev ||
            prev.onboardingCompleted !== merged.onboardingCompleted ||
            prev.settings !== merged.settings ||
            prev.displayName !== merged.displayName ||
            prev.photoURL !== merged.photoURL;

          if (changed) {
            prevUserRef.current = merged;
            if (merged.onboardingCompleted) {
              setOnboardingRequired(false);
            } else {
              setOnboardingRequired(true);
            }
            setUser(merged);

            const settings = normalizeSettings(userData);
            applyAppearance(settings.appearance);
            applyNotificationPreferences(settings.notifications);
          }
          setLoading(false);
        }, (error) => {
          console.error("User doc listener error:", error);
          setLoading(false);
        });
      } else {
        reminderService.stop();
        if (unsubscribeSnapshot) unsubscribeSnapshot();
        clearNotificationPreferences();
        setUser(null);
        setOnboardingRequired(false);
        
        // Use localStorage preference or default to dark
        const savedTheme = localStorage.getItem('theme') || 'dark';
        if (savedTheme === 'light') {
          document.documentElement.classList.add('light');
          document.documentElement.classList.remove('dark');
          document.documentElement.style.colorScheme = 'light';
        } else {
          document.documentElement.classList.add('dark');
          document.documentElement.classList.remove('light');
          document.documentElement.style.colorScheme = 'dark';
        }
        
        setLoading(false);
      }
    });

    return () => {
      unsubscribeAuth();
      if (unsubscribeSnapshot) unsubscribeSnapshot();
      window.removeEventListener('click', unlockAudio);
      window.removeEventListener('keydown', unlockAudio);
    };
  }, []);

  if (loading) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <LoadingBot segment="boot" caption />
      </div>
    );
  }

  return (
    <Router>
      <LiveSessionProvider>
        <VoiceProvider>
          <CallProvider>
            <CurrentUserProvider user={user}>
              <PostQueueProvider>
                <LiveStatusProvider>
                  <AppContent user={user} onboardingRequired={onboardingRequired} />
                  <CallInterface />
                  <PostQueueToast />
                </LiveStatusProvider>
              </PostQueueProvider>
            </CurrentUserProvider>
          </CallProvider>
          <Toaster 
          position="bottom-right"
          containerStyle={{ bottom: 'calc(5.25rem + env(safe-area-inset-bottom))' }}
          toastOptions={{
            style: {
              background: '#0B0F19',
              color: '#fff',
              border: '1px solid rgba(255, 255, 255, 0.1)',
            },
            success: {
              iconTheme: {
                primary: '#10B981',
                secondary: '#fff',
              },
            },
            error: {
              iconTheme: {
                primary: '#EF4444',
                secondary: '#fff',
              },
            },
          }}
        />
        </VoiceProvider>
      </LiveSessionProvider>
    </Router>
  );
}
