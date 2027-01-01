import React, { useState, useEffect, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Image,
  TouchableOpacity,
  SafeAreaView,
  TextInput,
  Animated,
  ActivityIndicator,
  Modal,
} from 'react-native';

import Mascot from './components/Mascot';
import CalendarModal from './components/CalendarModal';
import ProfileModal from './components/ProfileModal';
import WelcomePage from './components/WelcomePage';
import TherapistPortalModal from './components/TherapistPortalModal';
import FindCarePage from './components/FindCarePage';
import AuthModal from './components/AuthModal';

import {
  checkBackendStatus,
  clearAuthToken,
  submitTextEntry,
  submitAudioEntry,
} from './services/api';

// ─── Hero Screen (patient check-in view) ──────────────────────────────────────
function HeroScreen({ account, onBack, onNavigateToFindCare, onSignOut, onSelectAccount }) {
  const userId = account?.user_id ?? 'demo_escalating';
  const [backendOnline, setBackendOnline] = useState(false);

  // Modals
  const [calendarVisible, setCalendarVisible] = useState(false);
  const [profileVisible, setProfileVisible] = useState(false);
  const [crisisModalVisible, setCrisisModalVisible] = useState(false);

  // Recording & Input States
  const [isRecording, setIsRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [showTextInput, setShowTextInput] = useState(false);
  const [textInput, setTextInput] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submittingMode, setSubmittingMode] = useState('text'); // 'audio' | 'text'
  const [voiceError, setVoiceError] = useState('');
  const [lastResult, setLastResult] = useState(null);
  const [hasConsent, setHasConsent] = useState(true);

  // Audio Recording Refs
  const mediaRecorderRef = useRef(null);
  const mediaStreamRef = useRef(null);
  const audioChunksRef = useRef([]);
  const timerIntervalRef = useRef(null);

  // Animation values
  const micScaleAnim = useRef(new Animated.Value(1)).current;
  const pulseRing1 = useRef(new Animated.Value(1)).current;
  const pulseRing2 = useRef(new Animated.Value(1)).current;
  const pulseOpacity1 = useRef(new Animated.Value(0.6)).current;
  const pulseOpacity2 = useRef(new Animated.Value(0.4)).current;
  const resultFadeAnim = useRef(new Animated.Value(0)).current;

  // Backend health check
  useEffect(() => {
    checkBackendStatus().then((online) => setBackendOnline(online));
    const interval = setInterval(() => {
      checkBackendStatus().then((online) => setBackendOnline(online));
    }, 10000);
    return () => clearInterval(interval);
  }, []);

  // Timer for audio recording + wave visualizer animation
  useEffect(() => {
    if (isRecording) {
      setRecordingSeconds(0);
      timerIntervalRef.current = setInterval(() => {
        setRecordingSeconds((sec) => sec + 1);
      }, 1000);

      // Mic pulse
      Animated.loop(
        Animated.sequence([
          Animated.timing(micScaleAnim, { toValue: 1.06, duration: 450, useNativeDriver: true }),
          Animated.timing(micScaleAnim, { toValue: 1.0, duration: 450, useNativeDriver: true }),
        ])
      ).start();

      // Expanding audio wave rings
      Animated.loop(
        Animated.parallel([
          Animated.sequence([
            Animated.timing(pulseRing1, { toValue: 1.5, duration: 900, useNativeDriver: true }),
            Animated.timing(pulseRing1, { toValue: 1.0, duration: 0, useNativeDriver: true }),
          ]),
          Animated.sequence([
            Animated.timing(pulseOpacity1, { toValue: 0, duration: 900, useNativeDriver: true }),
            Animated.timing(pulseOpacity1, { toValue: 0.6, duration: 0, useNativeDriver: true }),
          ]),
          Animated.sequence([
            Animated.timing(pulseRing2, { toValue: 1.8, duration: 1200, useNativeDriver: true }),
            Animated.timing(pulseRing2, { toValue: 1.0, duration: 0, useNativeDriver: true }),
          ]),
          Animated.sequence([
            Animated.timing(pulseOpacity2, { toValue: 0, duration: 1200, useNativeDriver: true }),
            Animated.timing(pulseOpacity2, { toValue: 0.4, duration: 0, useNativeDriver: true }),
          ]),
        ])
      ).start();
    } else {
      if (timerIntervalRef.current) clearInterval(timerIntervalRef.current);
      micScaleAnim.setValue(1);
      pulseRing1.setValue(1);
      pulseRing2.setValue(1);
      pulseOpacity1.setValue(0);
      pulseOpacity2.setValue(0);
    }
    return () => {
      if (timerIntervalRef.current) clearInterval(timerIntervalRef.current);
    };
  }, [isRecording]);

  const getSupportedAudioMimeType = () => {
    if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
      return '';
    }
    const candidates = [
      'audio/webm;codecs=opus',
      'audio/webm',
      'audio/mp4',
      'audio/ogg;codecs=opus',
    ];
    return candidates.find((type) => MediaRecorder.isTypeSupported(type)) || '';
  };

  useEffect(() => {
    return () => {
      if (mediaStreamRef.current) {
        mediaStreamRef.current.getTracks().forEach((track) => track.stop());
        mediaStreamRef.current = null;
      }
    };
  }, []);

  const toggleRecording = async () => {
    if (isSubmitting) return;

    if (isRecording) {
      setIsRecording(false);
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        setSubmittingMode('audio');
        setIsSubmitting(true);
        mediaRecorderRef.current.stop();
      }
      return;
    }

    setLastResult(null);
    setVoiceError('');
    resultFadeAnim.setValue(0);

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      !navigator.mediaDevices.getUserMedia ||
      typeof MediaRecorder === 'undefined'
    ) {
      setVoiceError('Microphone audio recording is not supported in this browser. Please type your reflection below.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;

      const preferredMimeType = getSupportedAudioMimeType();
      const recorder = preferredMimeType
        ? new MediaRecorder(stream, { mimeType: preferredMimeType })
        : new MediaRecorder(stream);

      mediaRecorderRef.current = recorder;
      audioChunksRef.current = [];

      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          audioChunksRef.current.push(event.data);
        }
      };

      recorder.onstop = async () => {
        stream.getTracks().forEach((track) => track.stop());
        mediaStreamRef.current = null;
        mediaRecorderRef.current = null;

        const mimeType = recorder.mimeType || preferredMimeType || 'audio/webm';
        const audioBlob = new Blob(audioChunksRef.current, { type: mimeType });
        audioChunksRef.current = [];

        try {
          const res = await submitAudioEntry(userId, audioBlob);
          handleEntrySuccess(res);
        } catch (err) {
          setIsSubmitting(false);
          setVoiceError(err.message || 'Voice transcription failed. Make sure the backend is running at 127.0.0.1:8000.');
        }
      };

      recorder.start();
      setIsRecording(true);
    } catch (err) {
      setVoiceError(`Microphone access unavailable (${err.message || 'permission denied'}). Please allow mic access or type below.`);
    }
  };

  const handleTextSubmit = async () => {
    if (!textInput.trim() || isSubmitting) return;
    setSubmittingMode('text');
    setIsSubmitting(true);
    setVoiceError('');
    setLastResult(null);
    resultFadeAnim.setValue(0);
    const res = await submitTextEntry(userId, textInput.trim());
    setTextInput('');
    setShowTextInput(false);
    handleEntrySuccess(res);
  };

  const handleEntrySuccess = (entry) => {
    setIsSubmitting(false);
    if (!entry) return;
    setLastResult(entry);
    Animated.timing(resultFadeAnim, {
      toValue: 1,
      duration: 500,
      useNativeDriver: true,
    }).start();

    const isAcute = entry?.is_flagged || entry?.show_crisis_resources ||
      /(?:kill myself|want to die|kms|suicide|end it all|hit me|beat me|abused me|abusing me|domestic violence|physically hurt me|hurt myself|no point in living)/i.test(entry?.transcript || '');
    if (isAcute) {
      setCrisisModalVisible(true);
    }
  };

  const formatSeconds = (sec) => {
    const mins = Math.floor(sec / 60);
    const s = sec % 60;
    return `${mins}:${s < 10 ? '0' : ''}${s}`;
  };

  return (
    <SafeAreaView style={styles.container}>
      {/* Top Header */}
      <View style={styles.header}>
        {/* Profile Button (Top-Left) */}
        <TouchableOpacity
          style={styles.iconButton}
          onPress={() => setProfileVisible(true)}
          accessibilityLabel="Profile and Settings"
        >
          <Image
            source={{ uri: '/user-icon.png' }}
            style={styles.headerIcon}
            resizeMode="contain"
          />
        </TouchableOpacity>

        {/* Centered Brand */}
        <View style={styles.titleWrapper} pointerEvents="none">
          <Text style={styles.headerTitle}>Breadcrumbs</Text>
        </View>

        {/* Calendar Button (Top-Right) */}
        <TouchableOpacity
          style={styles.iconButton}
          onPress={() => setCalendarVisible(true)}
          accessibilityLabel="Calendar Timeline"
        >
          <Image
            source={{ uri: '/calendar-icon.png' }}
            style={styles.headerIcon}
            resizeMode="contain"
          />
        </TouchableOpacity>
      </View>

      {/* Main Check-in Stage */}
      <View style={styles.mainStage}>
        <View style={styles.circleStage}>
          <Mascot state={isRecording ? 'listening' : isSubmitting ? 'thinking' : 'idle'} size={95} />
        </View>

        <Text style={styles.promptText}>"How was your day?"</Text>

        {isRecording && (
          <View style={styles.recordingPill}>
            <View style={styles.recordingDot} />
            <Text style={styles.recordingText}>Listening... {formatSeconds(recordingSeconds)}</Text>
          </View>
        )}

        {isSubmitting && (
          <View style={styles.submittingBox}>
            <ActivityIndicator size="small" color="#5C3818" />
            <Text style={styles.submittingText}>
              {submittingMode === 'audio'
                ? 'Transcribing locally with Whisper & analyzing...'
                : 'Analyzing emotional reflection...'}
            </Text>
          </View>
        )}

        {/* Animated Microphone with Audio Waveform Pulsing Rings */}
        <View style={styles.micAnchorContainer}>
          {isRecording && (
            <>
              <Animated.View
                style={[
                  styles.pulseRing,
                  {
                    transform: [{ scale: pulseRing1 }],
                    opacity: pulseOpacity1,
                  },
                ]}
              />
              <Animated.View
                style={[
                  styles.pulseRing,
                  {
                    transform: [{ scale: pulseRing2 }],
                    opacity: pulseOpacity2,
                  },
                ]}
              />
            </>
          )}

          <Animated.View style={{ transform: [{ scale: micScaleAnim }], zIndex: 10 }}>
            <TouchableOpacity
              style={[styles.micPillWrapper, isRecording && styles.micPillActive]}
              onPress={toggleRecording}
              disabled={isSubmitting}
              activeOpacity={0.85}
              accessibilityLabel={isRecording ? 'Stop Recording' : 'Start Voice Check-in'}
            >
              <Image
                source={{ uri: '/mic-pill.png' }}
                style={styles.micPillImage}
                resizeMode="contain"
              />
            </TouchableOpacity>
          </Animated.View>
        </View>

        {voiceError ? (
          <View style={styles.voiceErrorBox}>
            <Text style={styles.voiceErrorText}>⚠️ {voiceError}</Text>
          </View>
        ) : null}

        <TouchableOpacity
          style={styles.typeToggleBtn}
          onPress={() => setShowTextInput(!showTextInput)}
        >
          <Text style={styles.typeToggleText}>
            {showTextInput ? '▲ Close text input' : '✍️ Or write a reflection'}
          </Text>
        </TouchableOpacity>

        {/* 1-Click Interactive Consent & Privacy Notice */}
        <TouchableOpacity
          style={styles.consentRow}
          onPress={() => setHasConsent(!hasConsent)}
          activeOpacity={0.8}
        >
          <Text style={styles.consentCheckbox}>{hasConsent ? '☑️' : '◻️'}</Text>
          <Text style={styles.consentText}>
            <Text style={styles.consentBold}>Private &amp; on-device:</Text> Raw audio is transcribed in-memory &amp; deleted immediately.
          </Text>
        </TouchableOpacity>

        {showTextInput && (
          <View style={styles.textInputContainer}>
            <TextInput
              style={styles.textInputField}
              placeholder="Tell Breadcrumbs what was on your mind today..."
              placeholderTextColor="#8D633D"
              multiline
              value={textInput}
              onChangeText={setTextInput}
            />
            <TouchableOpacity
              style={[styles.sendBtn, !textInput.trim() && styles.sendBtnDisabled]}
              onPress={handleTextSubmit}
              disabled={!textInput.trim() || isSubmitting}
            >
              <Text style={styles.sendBtnText}>Save Breadcrumb</Text>
            </TouchableOpacity>
          </View>
        )}

        {/* Patient-Safe Reflection Card (Zero Clinical Scores) */}
        {lastResult && (() => {
          const score = lastResult.stress_score ?? 0.5;
          const isStressor = Boolean(lastResult.is_flagged) ||
            (lastResult.is_stressor !== undefined ? Boolean(lastResult.is_stressor) : (score >= 0.35));

          return (
            <Animated.View style={[styles.resultCard, { opacity: resultFadeAnim }]}>
              <View style={styles.resultHeader}>
                <Text style={styles.resultCheck}>✓ Check-in Logged</Text>
                <Text style={styles.resultCategory}>📂 {lastResult.category}</Text>
              </View>
              <Text style={styles.resultMessageText}>
                {isStressor
                  ? 'We hear you — navigating this can feel heavy. Your reflection has been safely saved. 🌱'
                  : 'Thank you for sharing. Your reflection has been saved — taking a moment to pause and reflect matters. ☀️'}
              </Text>
              {isStressor && (
                <TouchableOpacity
                  style={styles.findCareActionBtn}
                  onPress={onNavigateToFindCare}
                  activeOpacity={0.85}
                >
                  <Text style={styles.findCareActionBtnText}>🌿 Explore Matched Care Practitioners →</Text>
                </TouchableOpacity>
              )}
            </Animated.View>
          );
        })()}
      </View>

      {/* Modals */}
      <CalendarModal
        visible={calendarVisible}
        onClose={() => setCalendarVisible(false)}
        userId={userId}
      />
      <ProfileModal
        visible={profileVisible}
        onClose={() => setProfileVisible(false)}
        userId={userId}
        onSelectUser={(uid) => {
          if (onSelectAccount) {
            onSelectAccount({ user_id: uid, display_name: uid, role: 'patient' });
          }
        }}
        onOpenReport={() => {}}
        onSignOut={onSignOut}
        backendOnline={backendOnline}
      />

      {/* Immediate Emergency Crisis Helplines Dialog (India) */}
      <Modal
        visible={crisisModalVisible}
        transparent={true}
        animationType="fade"
        onRequestClose={() => setCrisisModalVisible(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.crisisModalBox}>
            <View style={styles.modalHeader}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <Text style={{ fontSize: 20 }}>🛟</Text>
                <Text style={[styles.modalHeaderTitle, { color: '#991B1B' }]}>Immediate Support Available (24/7)</Text>
              </View>
              <TouchableOpacity onPress={() => setCrisisModalVisible(false)}>
                <Text style={styles.modalCloseIcon}>✕</Text>
              </TouchableOpacity>
            </View>

            <Text style={styles.crisisModalDesc}>
              We noticed you might be going through an overwhelming or unsafe moment. You are not alone — free, confidential, 24/7 crisis support is available right now across India:
            </Text>

            <View style={styles.crisisOptionsList}>
              {/* Tele-MANAS */}
              <TouchableOpacity
                style={styles.crisisOptionBtn}
                onPress={() => {
                  try { window.open('tel:14416', '_self'); } catch {}
                }}
              >
                <Text style={styles.crisisOptionIcon}>📞</Text>
                <View style={{ flex: 1 }}>
                  <Text style={styles.crisisOptionTitle}>Tele-MANAS: Call 14416</Text>
                  <Text style={styles.crisisOptionSubtitle}>Govt of India 24/7 Toll-Free National Mental Health Helpline</Text>
                </View>
                <Text style={styles.crisisOptionArrow}>→</Text>
              </TouchableOpacity>

              {/* KIRAN */}
              <TouchableOpacity
                style={[styles.crisisOptionBtn, { borderColor: '#3B7A57' }]}
                onPress={() => {
                  try { window.open('tel:18005990019', '_self'); } catch {}
                }}
              >
                <Text style={styles.crisisOptionIcon}>📞</Text>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.crisisOptionTitle, { color: '#2D5E43' }]}>KIRAN: 1800-599-0019</Text>
                  <Text style={styles.crisisOptionSubtitle}>Ministry of Social Justice 24/7 Helpline</Text>
                </View>
                <Text style={styles.crisisOptionArrow}>→</Text>
              </TouchableOpacity>

              {/* Vandrevala Foundation */}
              <TouchableOpacity
                style={styles.crisisOptionBtn}
                onPress={() => {
                  try { window.open('tel:+919999666555', '_self'); } catch {}
                }}
              >
                <Text style={styles.crisisOptionIcon}>💬</Text>
                <View style={{ flex: 1 }}>
                  <Text style={styles.crisisOptionTitle}>Vandrevala Foundation: 9999 666 555</Text>
                  <Text style={styles.crisisOptionSubtitle}>24/7 Free Crisis Counseling &amp; WhatsApp Support</Text>
                </View>
                <Text style={styles.crisisOptionArrow}>→</Text>
              </TouchableOpacity>
            </View>

            <TouchableOpacity
              style={styles.closeCrisisModalBtn}
              onPress={() => setCrisisModalVisible(false)}
            >
              <Text style={styles.closeCrisisModalBtnText}>I'm Safe / Close</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* Back to Welcome */}
      <TouchableOpacity style={styles.signOutBtn} onPress={onBack}>
        <Text style={styles.signOutText}>← Back to Welcome</Text>
      </TouchableOpacity>
    </SafeAreaView>
  );
}

// ─── Root Router with LocalStorage Session Persistence ────────────────────────
export default function App() {
  const [screen, setScreen] = useState('welcome');
  const [activeAccount, setActiveAccount] = useState(null);
  const [authModalVisible, setAuthModalVisible] = useState(false);

  // Restore session from localStorage on initial boot
  useEffect(() => {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        const savedAccount = window.localStorage.getItem('breadcrumbs_active_account');
        if (savedAccount) {
          const parsed = JSON.parse(savedAccount);
          setActiveAccount(parsed);
          if (parsed.role === 'therapist') {
            setScreen('therapist');
          } else {
            setScreen('hero');
          }
        }
      }
    } catch (e) {
      console.warn('Could not restore session from storage:', e);
    }
  }, []);

  const handleEnterAsPatient = (account) => {
    setActiveAccount(account);
    setScreen('hero');
    saveSession(account);
  };

  const handleEnterAsTherapist = (account) => {
    setActiveAccount(account);
    setScreen('therapist');
    saveSession(account);
  };

  const handleSelectPatient = (patient) => {
    setActiveAccount(patient);
    setScreen('hero');
    saveSession(patient);
  };

  const handleSignOut = () => {
    setActiveAccount(null);
    setScreen('welcome');
    clearAuthToken();
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.removeItem('breadcrumbs_active_account');
      }
    } catch {}
  };

  const saveSession = (acc) => {
    try {
      if (typeof window !== 'undefined' && window.localStorage && acc) {
        window.localStorage.setItem('breadcrumbs_active_account', JSON.stringify(acc));
      }
    } catch (e) {
      console.warn('Could not persist session:', e);
    }
  };

  if (screen === 'welcome') {
    return (
      <WelcomePage
        onEnterAsPatient={handleEnterAsPatient}
        onEnterAsTherapist={handleEnterAsTherapist}
      />
    );
  }

  if (screen === 'therapist') {
    return (
      <TherapistPortalModal
        visible={true}
        onClose={handleSignOut}
        therapistId={activeAccount?.user_id || 'demo_therapist'}
        therapistAccount={activeAccount}
        onSelectPatient={handleSelectPatient}
      />
    );
  }

  if (screen === 'findCare') {
    return (
      <>
        <FindCarePage
          account={activeAccount}
          onNavigateToCheckIn={() => setScreen('hero')}
          onOpenAuth={() => setAuthModalVisible(true)}
          onSignOut={handleSignOut}
        />
        <AuthModal
          visible={authModalVisible}
          onClose={() => setAuthModalVisible(false)}
          onSuccess={(account) => {
            setActiveAccount(account);
            saveSession(account);
            setAuthModalVisible(false);
          }}
          initialRole="patient"
        />
      </>
    );
  }

  return (
    <HeroScreen
      account={activeAccount}
      onBack={handleSignOut}
      onNavigateToFindCare={() => setScreen('findCare')}
      onSignOut={handleSignOut}
      onSelectAccount={handleSelectPatient}
    />
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#F6EAC9',
    width: '100%',
    height: '100%',
    display: 'flex',
    flexDirection: 'column',
  },
  header: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 28,
    paddingTop: 22,
    paddingBottom: 14,
    position: 'relative',
    zIndex: 20,
  },
  titleWrapper: {
    position: 'absolute',
    left: 0,
    right: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconButton: {
    padding: 10,
    borderRadius: 14,
    backgroundColor: 'rgba(251, 242, 217, 0.65)',
    zIndex: 30,
  },
  headerIcon: {
    width: 28,
    height: 28,
  },
  headerTitle: {
    fontSize: 28,
    fontWeight: '700',
    color: '#4A2E18',
    fontFamily: 'Fraunces, Georgia, serif',
    letterSpacing: -0.3,
    textAlign: 'center',
  },
  mainStage: {
    flex: 1,
    width: '100%',
    maxWidth: 500,
    alignSelf: 'center',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
    paddingBottom: 28,
  },
  circleStage: {
    width: 220,
    height: 220,
    borderRadius: 110,
    backgroundColor: '#FBF2D9',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#7A4215',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.04,
    shadowRadius: 16,
    marginBottom: 24,
  },
  promptText: {
    fontSize: 24,
    fontStyle: 'italic',
    color: '#4A2E18',
    fontFamily: 'Fraunces, Georgia, serif',
    fontWeight: '500',
    textAlign: 'center',
    marginBottom: 16,
    letterSpacing: -0.2,
  },
  recordingPill: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FEE2E2',
    borderColor: '#DC2626',
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 20,
    marginBottom: 12,
  },
  recordingDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: '#DC2626',
    marginRight: 8,
  },
  recordingText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#991B1B',
  },
  submittingBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 12,
  },
  submittingText: {
    fontSize: 13,
    color: '#6B4423',
    fontStyle: 'italic',
  },
  voiceErrorBox: {
    marginTop: 10,
    backgroundColor: '#FEE2E2',
    borderColor: '#DC2626',
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 8,
    maxWidth: 340,
  },
  voiceErrorText: {
    fontSize: 12,
    color: '#991B1B',
    fontWeight: '600',
    textAlign: 'center',
  },

  // Mic Pulse Visualizer
  micAnchorContainer: {
    position: 'relative',
    alignItems: 'center',
    justifyContent: 'center',
    width: 180,
    height: 60,
  },
  pulseRing: {
    position: 'absolute',
    width: 172,
    height: 48,
    borderRadius: 24,
    backgroundColor: 'rgba(220, 38, 38, 0.25)',
    borderWidth: 1.5,
    borderColor: '#DC2626',
  },
  micPillWrapper: {
    width: 172,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 24,
  },
  micPillActive: {
    shadowColor: '#DC2626',
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.5,
    shadowRadius: 14,
  },
  micPillImage: {
    width: 172,
    height: 48,
  },

  typeToggleBtn: {
    marginTop: 14,
    paddingVertical: 6,
    paddingHorizontal: 12,
  },
  typeToggleText: {
    fontSize: 13,
    color: '#7C522D',
    fontWeight: '600',
  },

  // Consent Row
  consentRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 8,
    marginBottom: 6,
    paddingHorizontal: 10,
  },
  consentCheckbox: {
    fontSize: 12,
  },
  consentText: {
    fontSize: 11,
    color: '#7D5838',
    lineHeight: 15,
  },
  consentBold: {
    fontWeight: '700',
    color: '#4A2E18',
  },

  textInputContainer: {
    width: '100%',
    backgroundColor: '#FFFDF7',
    borderRadius: 16,
    padding: 12,
    marginTop: 10,
    borderWidth: 1,
    borderColor: 'rgba(74, 46, 24, 0.12)',
    shadowColor: '#4A2E18',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 8,
  },
  textInputField: {
    fontSize: 14,
    color: '#382211',
    minHeight: 64,
    textAlignVertical: 'top',
    padding: 6,
  },
  sendBtn: {
    backgroundColor: '#5C3818',
    borderRadius: 10,
    paddingVertical: 10,
    alignItems: 'center',
    marginTop: 8,
  },
  sendBtnDisabled: {
    opacity: 0.5,
  },
  sendBtnText: {
    color: '#FFFDF7',
    fontWeight: '700',
    fontSize: 13,
  },

  resultCard: {
    width: '100%',
    backgroundColor: '#FFFDF7',
    borderRadius: 16,
    padding: 16,
    marginTop: 16,
    borderWidth: 1,
    borderColor: 'rgba(74, 46, 24, 0.1)',
    shadowColor: '#4A2E18',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 8,
    gap: 8,
  },
  resultHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  resultCheck: {
    fontSize: 13,
    fontWeight: '700',
    color: '#16A34A',
  },
  resultCategory: {
    fontSize: 12,
    fontWeight: '600',
    color: '#6B4423',
  },
  resultMessageText: {
    fontSize: 13,
    color: '#6B4423',
    lineHeight: 18,
  },
  findCareActionBtn: {
    backgroundColor: '#FAF1E6',
    borderRadius: 10,
    paddingVertical: 8,
    alignItems: 'center',
    marginTop: 4,
    borderWidth: 1,
    borderColor: 'rgba(92, 58, 33, 0.12)',
  },
  findCareActionBtnText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#5C3818',
  },
  gentleAffirmation: {
    fontSize: 12,
    color: '#7C522D',
    fontStyle: 'italic',
    lineHeight: 18,
    marginTop: 4,
  },

  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(30, 15, 8, 0.65)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  crisisModalBox: {
    backgroundColor: '#FFFDF9',
    borderRadius: 24,
    padding: 24,
    width: '100%',
    maxWidth: 500,
    borderWidth: 1.5,
    borderColor: '#FECACA',
    shadowColor: '#991B1B',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.15,
    shadowRadius: 24,
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 12,
  },
  modalHeaderTitle: {
    fontSize: 16,
    fontWeight: '800',
    color: '#3B2313',
  },
  modalCloseIcon: {
    fontSize: 16,
    color: '#8C6239',
    fontWeight: '700',
    padding: 4,
  },
  crisisModalDesc: {
    fontSize: 13,
    color: '#5C3818',
    lineHeight: 20,
    marginBottom: 16,
  },
  crisisOptionsList: {
    gap: 10,
    marginBottom: 16,
  },
  crisisOptionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: '#FAF1E6',
    padding: 14,
    borderRadius: 14,
    borderWidth: 1.5,
    borderColor: '#EBDCCE',
  },
  crisisOptionIcon: {
    fontSize: 20,
  },
  crisisOptionTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: '#991B1B',
    marginBottom: 2,
  },
  crisisOptionSubtitle: {
    fontSize: 11,
    color: '#7D5838',
  },
  crisisOptionArrow: {
    fontSize: 16,
    fontWeight: '700',
    color: '#8C6239',
  },
  closeCrisisModalBtn: {
    backgroundColor: '#FAF1E6',
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#EBDCCE',
  },
  closeCrisisModalBtnText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#5C3A21',
  },

  signOutBtn: {
    position: 'absolute',
    bottom: 14,
    left: 20,
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: 10,
    backgroundColor: 'rgba(74, 46, 24, 0.08)',
  },
  signOutText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#7C522D',
  },
});