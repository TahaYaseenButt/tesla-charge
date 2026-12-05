import React, { useState, useEffect } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TextInput,
  TouchableOpacity,
  KeyboardAvoidingView,
  Platform,
  ActivityIndicator,
  Alert,
  ScrollView,
  Image,
} from 'react-native';
import * as Linking from 'expo-linking';
import { router } from 'expo-router';
import { useAuth } from '@/config/auth';
import { UI } from '@/constants/theme';
import { AmbientGlassBackdrop, GlassSurface } from '@/components/ui/GlassSurface';

const GOOGLE_ICON_URI = 'https://developers.google.com/identity/images/g-logo.png';

type ScreenMode = 'signin' | 'signup' | 'forgot';

export default function LoginScreen() {
  const { login, register, loginWithGoogle, sendEmailLink, completeEmailLink, resetPassword } = useAuth();
  const [mode, setMode] = useState<ScreenMode>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [focusedField, setFocusedField] = useState<string | null>(null);
  const [emailLinkSent, setEmailLinkSent] = useState(false);
  const [pastedLink, setPastedLink] = useState('');
  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);

  const navigateAfterAuth = (isConfigured: boolean) => {
    if (isConfigured) {
      router.replace('/(tabs)');
    } else {
      router.replace('/setup');
    }
  };

  useEffect(() => {
    const handleIncomingUrl = async (url: string | null) => {
      if (!url || !url.includes('oobCode=')) return;
      setLoading(true);
      setErrorMsg(null);
      const result = await completeEmailLink(url, email.trim() || undefined);
      setLoading(false);
      if (result.success) {
        navigateAfterAuth(result.isConfigured);
      } else if (result.error) {
        setMode('forgot');
        setEmailLinkSent(true);
        setPastedLink(url);
        setErrorMsg(result.error);
      }
    };

    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      handleIncomingUrl(window.location.href);
    } else {
      Linking.getInitialURL().then(handleIncomingUrl).catch(() => {});
      const sub = Linking.addEventListener('url', (ev) => handleIncomingUrl(ev.url));
      return () => sub.remove();
    }
  }, []);

  const switchMode = (next: ScreenMode) => {
    setMode(next);
    setEmailLinkSent(false);
    setErrorMsg(null);
    setInfoMsg(null);
  };

  const handlePasswordSubmit = async () => {
    setErrorMsg(null);
    setInfoMsg(null);
    const trimmedEmail = email.trim();
    const trimmedPassword = password.trim();

    if (!trimmedEmail || !trimmedPassword) {
      setErrorMsg('Enter your email and password to continue.');
      return;
    }

    setLoading(true);
    const result =
      mode === 'signin'
        ? await login(trimmedEmail, trimmedPassword)
        : await register(trimmedEmail, trimmedPassword);
    setLoading(false);

    if (result.success) {
      navigateAfterAuth(result.isConfigured);
    } else {
      setErrorMsg(result.error || 'Authentication failed. Check your credentials.');
      if (Platform.OS !== 'web') {
        Alert.alert(
          mode === 'signin' ? 'Sign In Failed' : 'Sign Up Failed',
          result.error || 'Please check your details.'
        );
      }
    }
  };

  const handleSendResetEmail = async () => {
    setErrorMsg(null);
    setInfoMsg(null);
    const trimmedEmail = email.trim();
    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setErrorMsg('Enter your registered email address.');
      return;
    }
    setLoading(true);
    const res = await resetPassword(trimmedEmail);
    setLoading(false);
    if (res.success) {
      setInfoMsg(`Password reset link sent to ${trimmedEmail}. Check your inbox.`);
    } else {
      setErrorMsg(res.error || 'Could not send reset email.');
    }
  };

  const handleSendEmailLink = async () => {
    setErrorMsg(null);
    setInfoMsg(null);
    const trimmedEmail = email.trim();
    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setErrorMsg('Enter a valid email address.');
      return;
    }
    setLoading(true);
    const res = await sendEmailLink(trimmedEmail);
    setLoading(false);
    if (res.success) {
      setEmailLinkSent(true);
      setInfoMsg(`One-tap sign-in link sent to ${trimmedEmail}. Tap it in your email to log in.`);
    } else {
      setErrorMsg(res.error || 'Could not send email sign-in link.');
    }
  };

  const handleVerifyPastedLink = async () => {
    setErrorMsg(null);
    const cleanUrl = pastedLink.trim();
    if (!cleanUrl) {
      setErrorMsg('Paste the sign-in link from your email.');
      return;
    }
    setLoading(true);
    const result = await completeEmailLink(cleanUrl, email.trim() || undefined);
    setLoading(false);
    if (result.success) {
      navigateAfterAuth(result.isConfigured);
    } else {
      setErrorMsg(result.error || 'Could not verify sign-in link.');
    }
  };

  const handleGoogleLogin = async () => {
    setErrorMsg(null);
    setInfoMsg(null);
    setGoogleLoading(true);
    const result = await loginWithGoogle();
    setGoogleLoading(false);

    if (result.success) {
      navigateAfterAuth(result.isConfigured);
    } else if (result.error) {
      setErrorMsg(result.error);
    }
  };

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={styles.container}
    >
      <AmbientGlassBackdrop />
      <ScrollView
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.inner}>
          {/* Header */}
          <View style={styles.header}>
            <Image
              source={require('@/assets/images/brand-logo.png')}
              style={styles.logo}
              resizeMode="contain"
            />
            <Text style={styles.title}>
              {mode === 'forgot'
                ? 'Reset password'
                : mode === 'signin'
                ? 'Sign in'
                : 'Create account'}
            </Text>
          </View>

          <GlassSurface intensity="strong" style={styles.glassPanel}>
          {/* Status Banners */}
          {errorMsg && (
            <View style={styles.errorBanner}>
              <Text style={styles.errorBannerText}>{errorMsg}</Text>
            </View>
          )}
          {infoMsg && (
            <View style={styles.infoBanner}>
              <Text style={styles.infoBannerText}>{infoMsg}</Text>
            </View>
          )}

          {/* Form */}
          <View style={styles.form}>
            <View style={styles.fieldGroup}>
              <Text style={styles.label}>Email</Text>
              <View style={[styles.inputBox, focusedField === 'email' && styles.inputBoxFocused]}>
                <TextInput
                  style={styles.input}
                  placeholder="name@example.com"
                  placeholderTextColor="#A3A3A3"
                  autoCapitalize="none"
                  keyboardType="email-address"
                  autoCorrect={false}
                  value={email}
                  onFocus={() => setFocusedField('email')}
                  onBlur={() => setFocusedField(null)}
                  onChangeText={(text) => {
                    setEmail(text);
                    if (errorMsg) setErrorMsg(null);
                  }}
                />
              </View>
            </View>

            {mode !== 'forgot' ? (
              <>
                <View style={styles.fieldGroup}>
                  <View style={styles.labelRow}>
                    <Text style={styles.label}>Password</Text>
                    {mode === 'signin' && (
                      <TouchableOpacity
                        onPress={() => switchMode('forgot')}
                        hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                      >
                        <Text style={styles.forgotLink}>Forgot password?</Text>
                      </TouchableOpacity>
                    )}
                  </View>
                  <View style={[styles.inputBox, focusedField === 'password' && styles.inputBoxFocused]}>
                    <TextInput
                      style={styles.input}
                      placeholder={mode === 'signup' ? 'Create a password (min 6 chars)' : 'Enter your password'}
                      placeholderTextColor="#A3A3A3"
                      secureTextEntry={!showPassword}
                      autoCapitalize="none"
                      autoCorrect={false}
                      value={password}
                      onFocus={() => setFocusedField('password')}
                      onBlur={() => setFocusedField(null)}
                      onChangeText={(text) => {
                        setPassword(text);
                        if (errorMsg) setErrorMsg(null);
                      }}
                    />
                    <TouchableOpacity
                      onPress={() => setShowPassword((v) => !v)}
                      hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                    >
                      <Text style={styles.toggleText}>{showPassword ? 'Hide' : 'Show'}</Text>
                    </TouchableOpacity>
                  </View>
                </View>

                <TouchableOpacity
                  style={[styles.primaryBtn, (loading || googleLoading) && styles.btnDisabled]}
                  onPress={handlePasswordSubmit}
                  disabled={loading || googleLoading}
                  activeOpacity={0.85}
                >
                  {loading ? (
                    <ActivityIndicator color="#FFFFFF" size="small" />
                  ) : (
                    <Text style={styles.primaryBtnText}>
                      {mode === 'signin' ? 'Sign in' : 'Sign up'}
                    </Text>
                  )}
                </TouchableOpacity>
              </>
            ) : (
              <>
                <TouchableOpacity
                  style={[styles.primaryBtn, (loading || googleLoading) && styles.btnDisabled]}
                  onPress={handleSendResetEmail}
                  disabled={loading || googleLoading}
                  activeOpacity={0.85}
                >
                  {loading ? (
                    <ActivityIndicator color="#FFFFFF" size="small" />
                  ) : (
                    <Text style={styles.primaryBtnText}>Send password reset link</Text>
                  )}
                </TouchableOpacity>

                <TouchableOpacity
                  style={[styles.outlineBtn, (loading || googleLoading) && styles.btnDisabled]}
                  onPress={handleSendEmailLink}
                  disabled={loading || googleLoading}
                  activeOpacity={0.8}
                >
                  <Text style={styles.outlineBtnText}>
                    {emailLinkSent ? 'Resend sign-in email link' : 'Sign in with email link'}
                  </Text>
                </TouchableOpacity>

                {emailLinkSent && (
                  <View style={styles.fieldGroup}>
                    <Text style={styles.label}>Or paste email link</Text>
                    <View style={styles.inputBox}>
                      <TextInput
                        style={styles.input}
                        placeholder="https://..."
                        placeholderTextColor="#A3A3A3"
                        autoCapitalize="none"
                        autoCorrect={false}
                        value={pastedLink}
                        onChangeText={setPastedLink}
                      />
                    </View>
                    <TouchableOpacity
                      style={styles.verifyBtn}
                      onPress={handleVerifyPastedLink}
                      disabled={loading}
                      activeOpacity={0.85}
                    >
                      <Text style={styles.verifyBtnText}>Verify link</Text>
                    </TouchableOpacity>
                  </View>
                )}
              </>
            )}
          </View>

          {/* Divider */}
          <View style={styles.dividerRow}>
            <View style={styles.dividerLine} />
            <Text style={styles.dividerText}>or</Text>
            <View style={styles.dividerLine} />
          </View>

          {/* Google (Gmail) Button */}
          <TouchableOpacity
            style={[styles.socialBtn, (googleLoading || loading) && styles.btnDisabled]}
            onPress={handleGoogleLogin}
            disabled={googleLoading || loading}
            activeOpacity={0.8}
          >
            {googleLoading ? (
              <ActivityIndicator color="#111111" size="small" />
            ) : (
              <>
                <Image source={{ uri: GOOGLE_ICON_URI }} style={styles.googleIcon} resizeMode="contain" />
                <Text style={styles.socialBtnText}>Continue with Google</Text>
              </>
            )}
          </TouchableOpacity>
          </GlassSurface>

          {/* Footer Switch */}
          <View style={styles.footerRow}>
            {mode === 'forgot' ? (
              <TouchableOpacity
                onPress={() => switchMode('signin')}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              >
                <Text style={styles.footerLink}>Back to sign in</Text>
              </TouchableOpacity>
            ) : (
              <>
                <Text style={styles.footerMuted}>
                  {mode === 'signin' ? "Don't have an account? " : 'Already have an account? '}
                </Text>
                <TouchableOpacity
                  onPress={() => switchMode(mode === 'signin' ? 'signup' : 'signin')}
                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                >
                  <Text style={styles.footerLink}>
                    {mode === 'signin' ? 'Sign up' : 'Sign in'}
                  </Text>
                </TouchableOpacity>
              </>
            )}
          </View>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: UI.bg,
  },
  scrollContent: {
    flexGrow: 1,
    justifyContent: 'center',
    paddingHorizontal: 22,
    paddingTop: Platform.OS === 'ios' ? 56 : 36,
    paddingBottom: 40,
  },
  inner: {
    width: '100%',
    maxWidth: 380,
    alignSelf: 'center',
  },
  glassPanel: {
    borderRadius: 24,
    padding: 20,
  },
  header: {
    alignItems: 'center',
    marginBottom: 22,
  },
  logo: {
    width: 52,
    height: 52,
    marginBottom: 14,
  },
  title: {
    fontSize: 24,
    fontWeight: '700',
    color: UI.text,
    letterSpacing: -0.5,
    textAlign: 'center',
  },
  subtitle: {
    fontSize: 14,
    color: UI.subtext,
    textAlign: 'center',
    lineHeight: 20,
  },
  errorBanner: {
    backgroundColor: '#FEF2F2',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 11,
    marginBottom: 16,
  },
  errorBannerText: {
    fontSize: 13,
    color: '#DC2626',
    fontWeight: '500',
    textAlign: 'center',
  },
  infoBanner: {
    backgroundColor: '#ECFDF5',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 11,
    marginBottom: 16,
  },
  infoBannerText: {
    fontSize: 13,
    color: '#059669',
    fontWeight: '500',
    textAlign: 'center',
  },
  form: {
    gap: 14,
  },
  fieldGroup: {
    gap: 6,
  },
  labelRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  label: {
    fontSize: 13,
    fontWeight: '600',
    color: '#111111',
    marginLeft: 2,
  },
  forgotLink: {
    fontSize: 13,
    fontWeight: '600',
    color: UI.blue,
  },
  inputBox: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(255, 255, 255, 0.72)',
    borderWidth: 1,
    borderColor: UI.glassBorder,
    borderRadius: 14,
    paddingHorizontal: 14,
    height: 48,
  },
  inputBoxFocused: {
    borderColor: UI.blue,
    backgroundColor: 'rgba(255, 255, 255, 0.96)',
  },
  input: {
    flex: 1,
    fontSize: 15,
    color: UI.text,
    height: '100%',
  },
  toggleText: {
    fontSize: 13,
    fontWeight: '600',
    color: UI.subtext,
    paddingLeft: 10,
  },
  primaryBtn: {
    backgroundColor: UI.blue,
    borderRadius: 14,
    height: 50,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 4,
  },
  primaryBtnText: {
    fontSize: 15,
    fontWeight: '600',
    color: '#FFFFFF',
  },
  outlineBtn: {
    backgroundColor: 'rgba(15, 23, 42, 0.05)',
    borderRadius: 14,
    height: 46,
    alignItems: 'center',
    justifyContent: 'center',
  },
  outlineBtnText: {
    fontSize: 14,
    fontWeight: '600',
    color: UI.text,
  },
  btnDisabled: {
    opacity: 0.65,
  },
  verifyBtn: {
    backgroundColor: '#059669',
    borderRadius: 12,
    height: 46,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 4,
  },
  verifyBtnText: {
    fontSize: 14,
    fontWeight: '600',
    color: '#FFFFFF',
  },
  dividerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginVertical: 22,
    gap: 12,
  },
  dividerLine: {
    flex: 1,
    height: 1,
    backgroundColor: '#EBEBEB',
  },
  dividerText: {
    fontSize: 12,
    fontWeight: '500',
    color: '#A3A3A3',
  },
  socialBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    backgroundColor: 'rgba(255, 255, 255, 0.92)',
    borderWidth: 1,
    borderColor: UI.glassBorder,
    borderRadius: 14,
    height: 50,
  },
  googleIcon: {
    width: 18,
    height: 18,
  },
  socialBtnText: {
    fontSize: 15,
    fontWeight: '600',
    color: '#111111',
  },
  footerRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    marginTop: 26,
  },
  footerMuted: {
    fontSize: 14,
    color: '#737373',
  },
  footerLink: {
    fontSize: 14,
    fontWeight: '700',
    color: '#111111',
  },
});
