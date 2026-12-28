import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useState,
} from "react";

import { ApiError, getGitHubLoginUrl, getMe, logoutSession } from "../api/client";
import type { AuthUser } from "../types/review";

interface AuthContextValue {
  user: AuthUser | null;
  isAuthenticated: boolean;
  loading: boolean;
  loginWithGitHub: () => void;
  logout: () => Promise<void>;
  refreshAuth: () => Promise<AuthUser | null>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);

  const refreshAuth = useCallback(async (): Promise<AuthUser | null> => {
    try {
      const profile = await getMe();
      setUser(profile);
      return profile;
    } catch (err) {
      // Treat 401/503 (unauthenticated or OAuth unconfigured) silently as guest.
      if (err instanceof ApiError && (err.status === 401 || err.status === 503)) {
        setUser(null);
        return null;
      }
      setUser(null);
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshAuth();
  }, [refreshAuth]);

  const loginWithGitHub = useCallback(() => {
    window.location.assign(getGitHubLoginUrl());
  }, []);

  const logout = useCallback(async () => {
    try {
      await logoutSession();
    } catch {
      // Always clear local auth state even if network call fails.
    } finally {
      setUser(null);
    }
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        isAuthenticated: user !== null,
        loading,
        loginWithGitHub,
        logout,
        refreshAuth,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used inside an AuthProvider.");
  }
  return ctx;
}
