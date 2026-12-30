import React, { useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

function GoogleMark() {
  return (
    <svg viewBox="0 0 24 24" className="w-4 h-4 shrink-0" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
      />
      <path
        fill="#34A853"
        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
      />
      <path
        fill="#FBBC05"
        d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
      />
      <path
        fill="#EA4335"
        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
      />
    </svg>
  );
}

export default function GoogleSignInButton({
  label = 'Continue with Google',
  disabled = false,
  onSuccess,
  onError
}) {
  const { getGoogleAuthStatus, requestGoogleAuthUrl, completeGoogleSession } = useAuth();
  const [connecting, setConnecting] = useState(false);
  const popupRef = useRef(null);
  const pollTimerRef = useRef(null);
  const handledRef = useRef(false);

  const stopPolling = () => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  };

  useEffect(() => {
    const handleMessage = async (event) => {
      if (event.origin !== window.location.origin) return;
      if (!popupRef.current || event.source !== popupRef.current) return;

      if (event.data?.type === 'OAUTH_AUTH_SUCCESS') {
        handledRef.current = true;
        stopPolling();
        popupRef.current = null;
        try {
          const data = await completeGoogleSession();
          setConnecting(false);
          if (onSuccess && data) onSuccess(data);
        } catch (err) {
          setConnecting(false);
          if (onError) onError(err.message || 'Could not finish Google sign-in.');
        }
      } else if (event.data?.type === 'OAUTH_AUTH_ERROR') {
        handledRef.current = true;
        stopPolling();
        popupRef.current = null;
        setConnecting(false);
        if (onError) onError(event.data.error || 'Google sign-in failed.');
      }
    };

    window.addEventListener('message', handleMessage);
    return () => {
      window.removeEventListener('message', handleMessage);
      stopPolling();
    };
  }, [completeGoogleSession, onError, onSuccess]);

  const handleClick = async () => {
    if (connecting || disabled) return;
    handledRef.current = false;
    setConnecting(true);
    if (onError) onError('');

    try {
      const status = await getGoogleAuthStatus();
      if (!status?.configured) {
        setConnecting(false);
        if (onError) {
          onError(
            'Google Sign-In is not configured on this server yet. Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in environment settings.'
          );
        }
        return;
      }

      const authUrl = await requestGoogleAuthUrl();
      const popup = window.open(authUrl, 'agrinexus_google_oauth', 'width=520,height=640');
      if (!popup) {
        setConnecting(false);
        if (onError) {
          onError('Popup blocked. Please allow popups for this site to continue with Google.');
        }
        return;
      }

      popupRef.current = popup;
      stopPolling();
      pollTimerRef.current = window.setInterval(async () => {
        if (!popup.closed) return;
        stopPolling();
        popupRef.current = null;
        if (handledRef.current) return;
        try {
          const data = await completeGoogleSession({ silent: true });
          if (data && onSuccess) {
            onSuccess(data);
          }
        } catch (err) {
          if (onError) onError(err.message || 'Google sign-in failed.');
        } finally {
          setConnecting(false);
        }
      }, 500);
    } catch (err) {
      setConnecting(false);
      if (onError) onError(err.message || 'Google Sign-In is unavailable right now.');
    }
  };

  return (
    <button
      type="button"
      onClick={handleClick}
      disabled={disabled || connecting}
      className="w-full py-2.5 px-4 bg-white hover:bg-slate-50 border border-slate-300 hover:border-slate-400 text-slate-800 rounded-xl text-xs font-bold flex items-center justify-center space-x-2.5 shadow-sm transition-all disabled:opacity-50"
    >
      {connecting ? (
        <>
          <Loader2 className="w-4 h-4 animate-spin text-emerald-600 shrink-0" />
          <span>Connecting to Google...</span>
        </>
      ) : (
        <>
          <GoogleMark />
          <span>{label}</span>
        </>
      )}
    </button>
  );
}
