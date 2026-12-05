import React, { createContext, useContext, useState, useEffect } from 'react';
import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as WebBrowser from 'expo-web-browser';
import * as Linking from 'expo-linking';
import {
  GoogleAuthProvider,
  signInWithPopup,
  signInWithCredential,
  sendSignInLinkToEmail,
  isSignInWithEmailLink,
  signInWithEmailLink,
  sendPasswordResetEmail,
  fetchSignInMethodsForEmail,
} from 'firebase/auth';
import { apiRequest, setAuthToken, getAuthToken } from './api';
import { auth, firebaseConfig, parseFirestoreFields } from './firebase';

export interface StationLocation {
  latitude: number;
  longitude: number;
  accuracy?: number | null;
  address?: string;
  updatedAt?: string;
}

export interface UserProfile {
  uid: string;
  email: string;
  displayName?: string | null;
  stationId?: string;
  defaultChargerId?: string;
  defaultChargerModel?: string;
  role?: string;
}

export interface LoginResult {
  success: boolean;
  isConfigured: boolean;
  error?: string;
}

interface AuthContextType {
  isAuthenticated: boolean;
  isLoading: boolean;
  user: UserProfile | null;
  chargerId: string;
  chargerModel: string;
  stationLocation: StationLocation | null;
  isConfigured: boolean;
  tariffRate: number;
  currency: string;
  login: (email: string, pass: string, targetId?: string) => Promise<LoginResult>;
  register: (email: string, pass: string, targetId?: string) => Promise<LoginResult>;
  loginWithGoogle: () => Promise<LoginResult>;
  sendEmailLink: (email: string) => Promise<{ success: boolean; error?: string }>;
  completeEmailLink: (linkUrl: string, emailOverride?: string) => Promise<LoginResult>;
  resetPassword: (email: string) => Promise<{ success: boolean; error?: string }>;
  logout: () => Promise<void>;
  saveSetup: (model: string, id: string, loc: StationLocation | null) => Promise<void>;
  saveTariffRate: (rate: number, curr?: string) => Promise<void>;
  fetchRemoteConfig: (id: string) => Promise<{ model?: string; location?: StationLocation | null; isConfigured: boolean; tariffRate?: number; currency?: string }>;
}

const AuthContext = createContext<AuthContextType>({
  isAuthenticated: false,
  isLoading: true,
  user: null,
  chargerId: '',
  chargerModel: '',
  stationLocation: null,
  isConfigured: false,
  tariffRate: 125.0,
  currency: 'PKR',
  login: async () => ({ success: false, isConfigured: false }),
  register: async () => ({ success: false, isConfigured: false }),
  loginWithGoogle: async () => ({ success: false, isConfigured: false }),
  sendEmailLink: async () => ({ success: false }),
  completeEmailLink: async () => ({ success: false, isConfigured: false }),
  resetPassword: async () => ({ success: false }),
  logout: async () => {},
  saveSetup: async () => {},
  saveTariffRate: async () => {},
  fetchRemoteConfig: async () => ({ isConfigured: false }),
});

const AUTH_KEY = '@tesla_charge_auth';
const USER_KEY = '@tesla_charge_user_profile';
const CHARGER_ID_KEY = '@tesla_charge_id';
const CHARGER_MODEL_KEY = '@tesla_charge_model';
const LOCATION_KEY = '@tesla_charge_location';
const TARIFF_KEY = '@tesla_charge_tariff_rate';
const CURRENCY_KEY = '@tesla_charge_currency';

const EMAIL_LINK_PENDING_KEY = '@tesla_charge_email_link_pending';
const GOOGLE_WEB_CLIENT_ID =
  process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID ||
  '797990386202-r8c5ra4kl34n09kpue7r7gseosoas5q0.apps.googleusercontent.com';

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(false);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [chargerId, setChargerId] = useState<string>('');
  const [chargerModel, setChargerModel] = useState<string>('240kW');
  const [stationLocation, setStationLocation] = useState<StationLocation | null>(null);
  const [isConfigured, setIsConfigured] = useState<boolean>(false);
  const [tariffRate, setTariffRate] = useState<number>(125.0);
  const [currency, setCurrency] = useState<string>('PKR');

  const fetchRemoteConfig = async (id: string) => {
    const cleanId = (id || '').trim().toLowerCase();
    if (!cleanId) {
      return { isConfigured: false, tariffRate: 125, currency: 'PKR', model: '240kW' };
    }

    // 1. Try local/remote /api/chargers/:id
    try {
      const data = await apiRequest(`/api/chargers/${cleanId}`);
      if (data && data.charger) {
        const rate = Number(data.charger.tariffRate || 125);
        setTariffRate(rate);
        if (data.charger.currency) setCurrency(data.charger.currency);
        if (data.charger.model) setChargerModel(data.charger.model);

        return {
          model: data.charger.model || '240kW',
          location: data.charger.location || null,
          isConfigured: true,
          tariffRate: rate,
          currency: data.charger.currency || 'PKR',
        };
      }
    } catch (_err) {}

    // 2. Try /api/chargers/:id/live (which remote server serves)
    try {
      const data = await apiRequest(`/api/chargers/${cleanId}/live`);
      if (data && data.charger) {
        const rate = Number(data.charger.tariffRate || 125);
        setTariffRate(rate);
        if (data.charger.currency) setCurrency(data.charger.currency);
        if (data.charger.model) setChargerModel(data.charger.model);

        return {
          model: data.charger.model || '240kW',
          location: data.charger.location || null,
          isConfigured: true,
          tariffRate: rate,
          currency: data.charger.currency || 'PKR',
        };
      }
    } catch (_err) {}

    // 3. Fallback to direct Firestore REST API
    try {
      const res = await fetch(
        `https://firestore.googleapis.com/v1/projects/${firebaseConfig.projectId}/databases/(default)/documents/chargers/${encodeURIComponent(cleanId)}`
      );
      if (res.ok) {
        const docJson = await res.json();
        const d = parseFirestoreFields(docJson.fields || {});
        const rate = Number(d.tariffRate || 125);
        setTariffRate(rate);
        if (d.currency) setCurrency(d.currency);
        if (d.model) setChargerModel(d.model);

        return {
          model: d.model || '240kW',
          location: d.location || null,
          isConfigured: true,
          tariffRate: rate,
          currency: d.currency || 'PKR',
        };
      }
    } catch (_err) {}

    return { isConfigured: true, tariffRate: 125, currency: 'PKR', model: '240kW' };
  };

  useEffect(() => {
    let isMounted = true;

    (async () => {
      try {
        const [storedAuth, storedUser, storedId, storedModel, storedLoc, storedTariff, storedCurr] =
          await Promise.all([
            AsyncStorage.getItem(AUTH_KEY),
            AsyncStorage.getItem(USER_KEY),
            AsyncStorage.getItem(CHARGER_ID_KEY),
            AsyncStorage.getItem(CHARGER_MODEL_KEY),
            AsyncStorage.getItem(LOCATION_KEY),
            AsyncStorage.getItem(TARIFF_KEY),
            AsyncStorage.getItem(CURRENCY_KEY),
          ]);

        let parsedUser: UserProfile | null = null;
        if (storedUser) {
          try {
            parsedUser = JSON.parse(storedUser);
          } catch {}
        }

        // Determine active charger: prioritize user's bound stationId, then storedId
        const boundStation = (parsedUser?.stationId || parsedUser?.defaultChargerId || '').trim().toLowerCase();
        const activeId = boundStation || (storedId ? storedId.trim().toLowerCase() : '');
        const configured = Boolean(activeId);

        if (isMounted) {
          setChargerId(activeId);
          if (storedModel) setChargerModel(storedModel);
          if (storedLoc) {
            try { setStationLocation(JSON.parse(storedLoc)); } catch {}
          }
          if (storedTariff) setTariffRate(parseFloat(storedTariff) || 125.0);
          if (storedCurr) setCurrency(storedCurr);
        }

        const token = await getAuthToken();
        if (token && storedAuth === 'true' && parsedUser) {
          if (isMounted) {
            setUser(parsedUser);
            setIsAuthenticated(true);
          }
        }

        if (activeId) {
          await fetchRemoteConfig(activeId);
        }
        if (isMounted) setIsConfigured(configured);
      } catch (err) {
        console.error('Error restoring auth:', err);
      } finally {
        if (isMounted) setIsLoading(false);
      }
    })();

    return () => {
      isMounted = false;
    };
  }, []);

  const login = async (emailInput: string, passInput: string, targetId?: string): Promise<LoginResult> => {
    const email = emailInput.trim();
    const password = passInput;

    // 1. Offline admin emergency fallback
    if (email.toLowerCase() === 'admin' && password === 'admin') {
      const activeId = targetId?.trim().toLowerCase() || 'charger1';
      const adminProfile: UserProfile = {
        uid: 'admin_local',
        email: 'admin@tesla-charge.local',
        displayName: 'Station Admin',
        stationId: activeId,
      };
      setIsAuthenticated(true);
      setUser(adminProfile);
      setChargerId(activeId);
      setIsConfigured(true);
      await AsyncStorage.setItem(AUTH_KEY, 'true');
      await AsyncStorage.setItem(USER_KEY, JSON.stringify(adminProfile));
      await AsyncStorage.setItem(CHARGER_ID_KEY, activeId);
      return { success: true, isConfigured: true };
    }

    let loginSuccess = false;
    let userProfile: UserProfile | null = null;
    let tokenToStore: string | null = null;
    let lastError: string = 'Unable to connect to server.';

    // 2. Try Direct Server Login (Local JWT or server /api/auth/login)
    try {
      const res = await apiRequest('/api/auth/login', {
        method: 'POST',
        body: { email, password },
        timeoutMs: 4000,
      });

      if (res && res.success && res.token && res.user) {
        loginSuccess = true;
        tokenToStore = res.token;
        const userStation = (res.user.stationId || res.user.defaultChargerId || targetId || '').trim().toLowerCase();
        userProfile = {
          uid: res.user.uid || res.user.id,
          email: res.user.email,
          displayName: res.user.displayName || email.split('@')[0],
          stationId: userStation,
          defaultChargerId: userStation,
          defaultChargerModel: res.user.defaultChargerModel,
          role: res.user.role,
        };
      } else if (res?.error) {
        lastError = res.error;
      }
    } catch (err: any) {
      if (err.message && err.message.includes('401')) {
        lastError = 'Invalid email or password. Please check your credentials.';
      } else {
        lastError = err.message || 'Server unavailable.';
      }
    }

    // 3. Fallback to Firebase Auth REST if server auth did not succeed (e.g. 404 on tesla-charge.online)
    if (!loginSuccess) {
      try {
        const fbRes = await fetch(
          `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${firebaseConfig.apiKey}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email, password, returnSecureToken: true }),
          }
        );

        const fbData = await fbRes.json().catch(() => ({}));

        if (fbRes.ok && fbData.idToken && fbData.localId) {
          loginSuccess = true;
          tokenToStore = fbData.idToken;
          const uid = fbData.localId;
          const userEmail = fbData.email || email;

          // Fetch user document from Firestore REST to get assigned stationId & model
          let assignedStation = (targetId || '').trim().toLowerCase();
          let assignedModel = '';

          try {
            const userDocRes = await fetch(
              `https://firestore.googleapis.com/v1/projects/${firebaseConfig.projectId}/databases/(default)/documents/users/${uid}`,
              {
                headers: {
                  Authorization: `Bearer ${fbData.idToken}`,
                  Accept: 'application/json',
                },
              }
            );

            if (userDocRes.ok) {
              const docData = await userDocRes.json();
              const fields = parseFirestoreFields(docData.fields || {});
              if (fields.defaultChargerId || fields.stationId) {
                assignedStation = (fields.defaultChargerId || fields.stationId).trim().toLowerCase();
              }
              if (fields.defaultChargerModel) {
                assignedModel = fields.defaultChargerModel;
              }
            }
          } catch (_e) {}

          // Fallback defaults ONLY for legacy hardcoded accounts if Firestore record was missing
          if (!assignedStation) {
            const em = email.toLowerCase();
            if (em.includes('hafeez')) {
              assignedStation = 'aziz light and solar';
              assignedModel = assignedModel || '60kW';
            } else if (em === 'telsa@teksa.cok' || em === 'tahayaseen942@gmail.com') {
              assignedStation = 'charger1';
              assignedModel = assignedModel || '240kW';
            }
          }

          userProfile = {
            uid,
            email: userEmail,
            displayName: fbData.displayName || userEmail.split('@')[0],
            stationId: assignedStation,
            defaultChargerId: assignedStation,
            defaultChargerModel: assignedModel,
            role: 'driver',
          };
        } else {
          const errMsg = fbData?.error?.message || '';
          if (
            errMsg === 'EMAIL_NOT_FOUND' ||
            errMsg === 'INVALID_PASSWORD' ||
            errMsg === 'INVALID_LOGIN_CREDENTIALS'
          ) {
            return {
              success: false,
              isConfigured: false,
              error: 'Invalid email or password. Please check your credentials.',
            };
          } else if (errMsg === 'USER_DISABLED') {
            return {
              success: false,
              isConfigured: false,
              error: 'This user account has been disabled.',
            };
          } else if (errMsg === 'TOO_MANY_ATTEMPTS_TRY_LATER') {
            return {
              success: false,
              isConfigured: false,
              error: 'Too many attempts. Please try again later.',
            };
          } else if (errMsg) {
            return {
              success: false,
              isConfigured: false,
              error: errMsg,
            };
          }
        }
      } catch (fbErr: any) {
        lastError = fbErr.message || lastError;
      }
    }

    if (loginSuccess && userProfile) {
      if (tokenToStore) {
        await setAuthToken(tokenToStore);
      }

      const configured = Boolean(userProfile.stationId);

      setIsAuthenticated(true);
      setUser(userProfile);
      setChargerId(userProfile.stationId || '');
      if (userProfile.defaultChargerModel) {
        setChargerModel(userProfile.defaultChargerModel);
      }
      setIsConfigured(configured);

      await AsyncStorage.setItem(AUTH_KEY, 'true');
      await AsyncStorage.setItem(USER_KEY, JSON.stringify(userProfile));
      if (userProfile.stationId) {
        await AsyncStorage.setItem(CHARGER_ID_KEY, userProfile.stationId);
        await fetchRemoteConfig(userProfile.stationId);
      } else {
        await AsyncStorage.removeItem(CHARGER_ID_KEY);
      }
      if (userProfile.defaultChargerModel) {
        await AsyncStorage.setItem(CHARGER_MODEL_KEY, userProfile.defaultChargerModel);
      }

      return { success: true, isConfigured: configured };
    }

    return {
      success: false,
      isConfigured: false,
      error: lastError || 'Invalid credentials or unable to reach auth server.',
    };
  };

  const register = async (emailInput: string, passInput: string, targetId?: string): Promise<LoginResult> => {
    const email = emailInput.trim();
    const password = passInput;
    const requestedStation = targetId ? targetId.trim().toLowerCase() : '';
    const hasInitialStation = Boolean(requestedStation);

    let registerSuccess = false;
    let userProfile: UserProfile | null = null;
    let tokenToStore: string | null = null;
    let lastError: string = 'Unable to register account.';

    // 1. Try local/remote backend server /api/auth/register
    try {
      const res = await apiRequest('/api/auth/register', {
        method: 'POST',
        body: { email, password, displayName: email.split('@')[0], stationId: requestedStation },
        timeoutMs: 4000,
      });

      if (res && res.success && res.token && res.user) {
        registerSuccess = true;
        tokenToStore = res.token;
        const assignedStation = (res.user.stationId || requestedStation).trim().toLowerCase();
        userProfile = {
          uid: res.user.uid || res.user.id,
          email: res.user.email,
          displayName: res.user.displayName,
          stationId: assignedStation,
          defaultChargerId: assignedStation,
        };
      } else if (res?.error) {
        lastError = res.error;
      }
    } catch (err: any) {
      if (err.message && err.message.includes('409')) {
        return { success: false, isConfigured: false, error: 'User with this email already exists.' };
      }
    }

    // 2. Fallback to Firebase Auth REST if server register not supported (e.g. 404 on tesla-charge.online)
    if (!registerSuccess) {
      try {
        const fbRes = await fetch(
          `https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=${firebaseConfig.apiKey}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email, password, returnSecureToken: true }),
          }
        );

        const fbData = await fbRes.json().catch(() => ({}));

        if (fbRes.ok && fbData.idToken && fbData.localId) {
          registerSuccess = true;
          tokenToStore = fbData.idToken;
          const uid = fbData.localId;
          const userEmail = fbData.email || email;

          // Record new user in Firestore REST
          try {
            await fetch(
              `https://firestore.googleapis.com/v1/projects/${firebaseConfig.projectId}/databases/(default)/documents/users/${uid}`,
              {
                method: 'PATCH',
                headers: {
                  Authorization: `Bearer ${tokenToStore}`,
                  'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                  fields: {
                    uid: { stringValue: uid },
                    email: { stringValue: userEmail },
                    stationId: { stringValue: requestedStation },
                    defaultChargerId: { stringValue: requestedStation },
                    role: { stringValue: 'driver' },
                    setupCompleted: { booleanValue: hasInitialStation },
                    createdAt: { stringValue: new Date().toISOString() },
                    lastLoginAt: { stringValue: new Date().toISOString() },
                  },
                }),
              }
            );
          } catch (_e) {}

          userProfile = {
            uid,
            email: userEmail,
            displayName: userEmail.split('@')[0],
            stationId: requestedStation,
            defaultChargerId: requestedStation,
          };
        } else {
          const errMsg = fbData?.error?.message || '';
          if (errMsg === 'EMAIL_EXISTS') {
            return {
              success: false,
              isConfigured: false,
              error: 'An account with this email address already exists. Please log in.',
            };
          } else if (errMsg.includes('WEAK_PASSWORD')) {
            return {
              success: false,
              isConfigured: false,
              error: 'Password should be at least 6 characters.',
            };
          } else if (errMsg) {
            return {
              success: false,
              isConfigured: false,
              error: errMsg,
            };
          }
        }
      } catch (fbErr: any) {
        lastError = fbErr.message || lastError;
      }
    }

    if (registerSuccess && userProfile) {
      if (tokenToStore) {
        await setAuthToken(tokenToStore);
      }

      const configured = Boolean(userProfile.stationId);

      setIsAuthenticated(true);
      setUser(userProfile);
      setChargerId(userProfile.stationId || '');
      setIsConfigured(configured);

      await AsyncStorage.setItem(AUTH_KEY, 'true');
      await AsyncStorage.setItem(USER_KEY, JSON.stringify(userProfile));
      if (userProfile.stationId) {
        await AsyncStorage.setItem(CHARGER_ID_KEY, userProfile.stationId);
        await fetchRemoteConfig(userProfile.stationId);
      } else {
        await AsyncStorage.removeItem(CHARGER_ID_KEY);
      }

      return { success: true, isConfigured: configured };
    }

    return {
      success: false,
      isConfigured: false,
      error: lastError || 'Unable to register account. Please check your credentials.',
    };
  };

  const finalizeFirebaseUser = async (fbUser: any): Promise<LoginResult> => {
    const idToken = await fbUser.getIdToken(true);
    const uid = fbUser.uid;
    const userEmail = fbUser.email || '';
    const displayName = fbUser.displayName || userEmail.split('@')[0] || 'User';
    const providerIds: string[] = Array.isArray(fbUser.providerData)
      ? fbUser.providerData.map((p: any) => String(p?.providerId || '')).filter(Boolean)
      : [];
    const primaryProvider =
      providerIds.includes('google.com') && !providerIds.includes('password') ? 'google' : 'password';

    let assignedStation = '';
    let assignedModel = '';

    try {
      const userDocRes = await fetch(
        `https://firestore.googleapis.com/v1/projects/${firebaseConfig.projectId}/databases/(default)/documents/users/${uid}`,
        {
          headers: {
            Authorization: `Bearer ${idToken}`,
            Accept: 'application/json',
          },
        }
      );
      if (userDocRes.ok) {
        const docData = await userDocRes.json();
        const fields = parseFirestoreFields(docData.fields || {});
        if (fields.defaultChargerId || fields.stationId) {
          assignedStation = String(fields.defaultChargerId || fields.stationId).trim().toLowerCase();
        }
        if (fields.defaultChargerModel) {
          assignedModel = String(fields.defaultChargerModel);
        }
        fetch(
          `https://firestore.googleapis.com/v1/projects/${firebaseConfig.projectId}/databases/(default)/documents/users/${uid}?updateMask.fieldPaths=authProvider&updateMask.fieldPaths=authProviders&updateMask.fieldPaths=lastLoginAt&updateMask.fieldPaths=email`,
          {
            method: 'PATCH',
            headers: {
              Authorization: `Bearer ${idToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              fields: {
                email: { stringValue: userEmail },
                authProvider: { stringValue: primaryProvider },
                authProviders: {
                  arrayValue: { values: providerIds.map((p) => ({ stringValue: p })) },
                },
                lastLoginAt: { stringValue: new Date().toISOString() },
              },
            }),
          }
        ).catch(() => {});
      } else if (userDocRes.status === 404) {
        await fetch(
          `https://firestore.googleapis.com/v1/projects/${firebaseConfig.projectId}/databases/(default)/documents/users/${uid}`,
          {
            method: 'PATCH',
            headers: {
              Authorization: `Bearer ${idToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              fields: {
                uid: { stringValue: uid },
                email: { stringValue: userEmail },
                displayName: { stringValue: displayName },
                authProvider: { stringValue: primaryProvider },
                authProviders: {
                  arrayValue: { values: providerIds.map((p) => ({ stringValue: p })) },
                },
                stationId: { stringValue: '' },
                defaultChargerId: { stringValue: '' },
                role: { stringValue: 'driver' },
                setupCompleted: { booleanValue: false },
                createdAt: { stringValue: new Date().toISOString() },
                lastLoginAt: { stringValue: new Date().toISOString() },
              },
            }),
          }
        );
      }
    } catch (_e) {}

    const userProfile: UserProfile = {
      uid,
      email: userEmail,
      displayName,
      stationId: assignedStation,
      defaultChargerId: assignedStation,
      defaultChargerModel: assignedModel,
      role: 'driver',
    };

    await setAuthToken(idToken);
    const configured = Boolean(assignedStation);
    setIsAuthenticated(true);
    setUser(userProfile);
    setChargerId(assignedStation);
    if (assignedModel) setChargerModel(assignedModel);
    setIsConfigured(configured);

    await AsyncStorage.setItem(AUTH_KEY, 'true');
    await AsyncStorage.setItem(USER_KEY, JSON.stringify(userProfile));
    if (assignedStation) {
      await AsyncStorage.setItem(CHARGER_ID_KEY, assignedStation);
      await fetchRemoteConfig(assignedStation);
    } else {
      await AsyncStorage.removeItem(CHARGER_ID_KEY);
    }
    if (assignedModel) {
      await AsyncStorage.setItem(CHARGER_MODEL_KEY, assignedModel);
    }

    return { success: true, isConfigured: configured };
  };

  const loginWithGoogle = async (): Promise<LoginResult> => {
    try {
      if (Platform.OS === 'web') {
        const provider = new GoogleAuthProvider();
        provider.setCustomParameters({ prompt: 'select_account' });
        const cred = await signInWithPopup(auth, provider);
        if (!cred?.user) {
          return { success: false, isConfigured: false, error: 'Google sign-in was cancelled.' };
        }
        return await finalizeFirebaseUser(cred.user);
      }

      const returnUrl = Linking.createURL('/login');
      const redirectUri = 'https://tesla-charge.online/auth/google-callback';
      const nonce = Math.random().toString(36).slice(2) + Date.now().toString(36);
      const authUrl =
        `https://accounts.google.com/o/oauth2/v2/auth?` +
        new URLSearchParams({
          client_id: GOOGLE_WEB_CLIENT_ID,
          redirect_uri: redirectUri,
          response_type: 'id_token',
          scope: 'openid email profile',
          prompt: 'select_account',
          nonce,
          state: returnUrl,
        }).toString();

      const res = await WebBrowser.openAuthSessionAsync(authUrl, returnUrl);
      if (res.type !== 'success' || !res.url) {
        return { success: false, isConfigured: false, error: 'Google sign-in was cancelled.' };
      }

      const hashPart = res.url.split('#')[1] || res.url.split('?')[1] || '';
      const params = new URLSearchParams(hashPart);
      const idToken = params.get('id_token');
      if (!idToken) {
        return { success: false, isConfigured: false, error: 'No Google ID token returned.' };
      }

      const googleCred = GoogleAuthProvider.credential(idToken);
      const cred = await signInWithCredential(auth, googleCred);
      return await finalizeFirebaseUser(cred.user);
    } catch (err: any) {
      return {
        success: false,
        isConfigured: false,
        error: err?.message || 'Google sign-in failed.',
      };
    }
  };

  const sendEmailLink = async (emailInput: string): Promise<{ success: boolean; error?: string }> => {
    const email = emailInput.trim();
    if (!email || !email.includes('@')) {
      return { success: false, error: 'Please enter a valid email address.' };
    }
    try {
      const continueUrl =
        Platform.OS === 'web' && typeof window !== 'undefined'
          ? `${window.location.origin}/login`
          : `https://${firebaseConfig.authDomain}/login`;

      await sendSignInLinkToEmail(auth, email, {
        url: continueUrl,
        handleCodeInApp: true,
        iOS: { bundleId: 'com.teslacharge.app' },
        android: { packageName: 'com.teslacharge.app', installApp: true },
      });
      await AsyncStorage.setItem(EMAIL_LINK_PENDING_KEY, email);
      return { success: true };
    } catch (err: any) {
      return {
        success: false,
        error: err?.message || 'Could not send sign-in link. Enable Email Link in Firebase Auth.',
      };
    }
  };

  const completeEmailLink = async (linkUrl: string, emailOverride?: string): Promise<LoginResult> => {
    try {
      if (!isSignInWithEmailLink(auth, linkUrl)) {
        return { success: false, isConfigured: false, error: 'Invalid or expired email sign-in link.' };
      }
      const savedEmail = (emailOverride || (await AsyncStorage.getItem(EMAIL_LINK_PENDING_KEY)) || '').trim();
      if (!savedEmail) {
        return {
          success: false,
          isConfigured: false,
          error: 'Please enter your email address to complete sign-in.',
        };
      }
      const cred = await signInWithEmailLink(auth, savedEmail, linkUrl);
      await AsyncStorage.removeItem(EMAIL_LINK_PENDING_KEY);
      return await finalizeFirebaseUser(cred.user);
    } catch (err: any) {
      return {
        success: false,
        isConfigured: false,
        error: err?.message || 'Failed to verify email link.',
      };
    }
  };

  const resetPassword = async (emailInput: string): Promise<{ success: boolean; error?: string }> => {
    const email = emailInput.trim();
    if (!email || !email.includes('@')) {
      return { success: false, error: 'Enter a valid email address.' };
    }
    try {
      const [methodsRes, serverCheck] = await Promise.all([
        fetchSignInMethodsForEmail(auth, email).catch(() => [] as string[]),
        apiRequest<{ success: boolean; exists?: boolean; authProvider?: string | null; providers?: string[] }>(
          '/api/auth/check-reset-method',
          { method: 'POST', body: { email }, timeoutMs: 8000 }
        ).catch(() => null),
      ]);

      const methods = Array.isArray(methodsRes) ? methodsRes : [];
      const serverExists = serverCheck?.exists;
      const serverProvider = serverCheck?.authProvider;
      const serverProviders = Array.isArray(serverCheck?.providers) ? serverCheck.providers : [];

      const hasPassword = methods.includes('password') || serverProviders.includes('password') || serverProvider === 'password';
      const hasGoogle = methods.includes('google.com') || serverProviders.includes('google.com') || serverProvider === 'google';

      if (serverCheck?.success && !serverExists && methods.length === 0) {
        return {
          success: false,
          error: 'No account found with this email address. Please sign up first.',
        };
      }

      if (hasGoogle && !hasPassword) {
        return {
          success: false,
          error: 'This account was created with Google. Please tap "Continue with Google" to sign in.',
        };
      }

      await sendPasswordResetEmail(auth, email);
      return { success: true };
    } catch (err: any) {
      return {
        success: false,
        error: err?.message || 'Could not send password reset email.',
      };
    }
  };

  const logout = async () => {
    setIsAuthenticated(false);
    setUser(null);
    setChargerId('');
    setIsConfigured(false);
    await setAuthToken(null);
    await AsyncStorage.multiRemove([
      AUTH_KEY,
      USER_KEY,
      CHARGER_ID_KEY,
      CHARGER_MODEL_KEY,
      LOCATION_KEY,
      TARIFF_KEY,
      CURRENCY_KEY,
    ]);
  };

  const saveSetup = async (model: string, id: string, loc: StationLocation | null) => {
    const cleanId = (id || '').trim().toLowerCase();
    if (!cleanId) return;

    setChargerModel(model);
    setChargerId(cleanId);
    setStationLocation(loc);
    setIsConfigured(true);

    if (user) {
      const updatedUser: UserProfile = {
        ...user,
        stationId: cleanId,
        defaultChargerId: cleanId,
        defaultChargerModel: model,
      };
      setUser(updatedUser);
      await AsyncStorage.setItem(USER_KEY, JSON.stringify(updatedUser));
    }

    await Promise.all([
      AsyncStorage.setItem(CHARGER_MODEL_KEY, model),
      AsyncStorage.setItem(CHARGER_ID_KEY, cleanId),
      loc ? AsyncStorage.setItem(LOCATION_KEY, JSON.stringify(loc)) : AsyncStorage.removeItem(LOCATION_KEY),
    ]);

    // 1. Sync station variant/model directly to server Firestore + RTDB
    try {
      await apiRequest(`/api/chargers/${encodeURIComponent(cleanId)}/setup`, {
        method: 'POST',
        body: { model, location: loc },
      });
    } catch (_e) {}

    try {
      await apiRequest('/api/auth/station', {
        method: 'POST',
        body: { stationId: cleanId, model },
      });
    } catch (_e) {}

    // 2. Persist stationId & defaultChargerModel into Firestore REST
    try {
      const token = await getAuthToken();
      if (token && user?.uid) {
        await fetch(
          `https://firestore.googleapis.com/v1/projects/${firebaseConfig.projectId}/databases/(default)/documents/users/${user.uid}?updateMask.fieldPaths=stationId&updateMask.fieldPaths=defaultChargerId&updateMask.fieldPaths=defaultChargerModel&updateMask.fieldPaths=setupCompleted`,
          {
            method: 'PATCH',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              fields: {
                stationId: { stringValue: cleanId },
                defaultChargerId: { stringValue: cleanId },
                defaultChargerModel: { stringValue: model },
                setupCompleted: { booleanValue: true },
              },
            }),
          }
        );
      }
    } catch (e) {
      console.warn('Failed to update Firestore user document on setup:', e);
    }

    await fetchRemoteConfig(cleanId);
  };

  const saveTariffRate = async (rate: number, curr: string = 'PKR') => {
    const r = Math.max(0, rate);
    const activeTarget = (chargerId || user?.stationId || user?.defaultChargerId || '').trim().toLowerCase();
    if (!activeTarget) return;
    setTariffRate(r);
    setCurrency(curr);
    await AsyncStorage.setItem(TARIFF_KEY, String(r));
    await AsyncStorage.setItem(CURRENCY_KEY, curr);

    try {
      await apiRequest(`/api/chargers/${encodeURIComponent(activeTarget)}/tariff`, {
        method: 'POST',
        body: { tariffRate: r },
      });
    } catch (_e) {}
  };

  return (
    <AuthContext.Provider
      value={{
        isAuthenticated,
        isLoading,
        user,
        chargerId,
        chargerModel,
        stationLocation,
        isConfigured,
        tariffRate,
        currency,
        login,
        register,
        loginWithGoogle,
        sendEmailLink,
        completeEmailLink,
        resetPassword,
        logout,
        saveSetup,
        saveTariffRate,
        fetchRemoteConfig,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => useContext(AuthContext);
