/**
 * api.js
 * 
 * Networking client for Breadcrumbs FastAPI Backend (http://127.0.0.1:8000)
 * Includes robust offline/demo fallbacks for all three clinical personas:
 *   - demo_escalating
 *   - demo_improving
 *   - demo_flagged
 */

const BASE_URL = (import.meta.env?.VITE_API_URL || 'http://127.0.0.1:8000').replace(/\/$/, '');
const TOKEN_STORAGE_KEY = 'breadcrumbs_auth_token';

export function getAuthToken() {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage.getItem(TOKEN_STORAGE_KEY) || '';
    }
  } catch {}
  return '';
}

export function setAuthToken(token) {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      if (token) window.localStorage.setItem(TOKEN_STORAGE_KEY, token);
      else window.localStorage.removeItem(TOKEN_STORAGE_KEY);
    }
  } catch {}
}

export function clearAuthToken() {
  setAuthToken('');
}

function authHeaders(extra = {}) {
  const token = getAuthToken();
  return token ? { Authorization: `Bearer ${token}`, ...extra } : { ...extra };
}

// In-memory fallback entries when backend is offline
const fallbackEntries = {
  demo_escalating: [
    { entry_id: 'e1', date: new Date(Date.now() - 13*86400000).toISOString(), transcript: "Work is fine, just a normal amount of deadlines.", category: "Work/Career", stress_score: 0.35, confidence: 0.82 },
    { entry_id: 'e2', date: new Date(Date.now() - 10*86400000).toISOString(), transcript: "A bit more pressure this week with the new project.", category: "Work/Career", stress_score: 0.45, confidence: 0.85 },
    { entry_id: 'e3', date: new Date(Date.now() - 7*86400000).toISOString(), transcript: "My manager keeps piling on deadlines, feeling stretched thin.", category: "Work/Career", stress_score: 0.58, confidence: 0.87 },
    { entry_id: 'e4', date: new Date(Date.now() - 4*86400000).toISOString(), transcript: "Barely sleeping, work has been completely overwhelming.", category: "Work/Career", stress_score: 0.71, confidence: 0.90 },
    { entry_id: 'e5', date: new Date(Date.now() - 1*86400000).toISOString(), transcript: "I can't keep up anymore, every day feels like drowning at work.", category: "Work/Career", stress_score: 0.83, confidence: 0.93 },
  ],
  demo_improving: [
    { entry_id: 'e6', date: new Date(Date.now() - 12*86400000).toISOString(), transcript: "Had a big disagreement with family, feeling really hurt.", category: "Family", stress_score: 0.72, confidence: 0.88 },
    { entry_id: 'e7', date: new Date(Date.now() - 8*86400000).toISOString(), transcript: "We talked through some things today. Still tense, but slightly clearer.", category: "Family", stress_score: 0.54, confidence: 0.86 },
    { entry_id: 'e8', date: new Date(Date.now() - 4*86400000).toISOString(), transcript: "Had a peaceful dinner together. Moving in a better direction.", category: "Family", stress_score: 0.38, confidence: 0.91 },
    { entry_id: 'e9', date: new Date(Date.now() - 1*86400000).toISOString(), transcript: "Feeling connected and supported today. Such a relief.", category: "Family", stress_score: 0.22, confidence: 0.95 },
  ],
  demo_flagged: [
    { entry_id: 'e10', date: new Date(Date.now() - 1*86400000).toISOString(), transcript: "I just can't take this anymore, I want to end it all.", category: "Mental Health", stress_score: 0.96, confidence: 0.98 },
  ]
};

export async function checkBackendStatus() {
  try {
    const res = await fetch(`${BASE_URL}/health`, { signal: AbortSignal.timeout(1500) });
    return res.ok;
  } catch {
    return false;
  }
}

export async function submitTextEntry(userId, transcript) {
  try {
    const res = await fetch(`${BASE_URL}/entries/text`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ transcript }),
      signal: AbortSignal.timeout(20000)
    });
    if (res.ok) return await res.json();
  } catch (e) {
    console.warn('Backend unavailable, using simulated response:', e.message);
  }

  // Simulated fallback response
  const lower = transcript.toLowerCase();
  let category = "General Reflection";
  let stress_score = 0.45;
  let is_stressor = false;

  if (lower.includes("die") || lower.includes("kill") || lower.includes("end it") || lower.includes("suicide") || lower.includes("hopeless") || lower.includes("kms") || lower.includes("hit me")) {
    category = "Crisis / Acute Risk";
    stress_score = 0.95;
    is_stressor = true;
  } else if (lower.includes("rent") || lower.includes("money") || lower.includes("evict") || lower.includes("broke") || lower.includes("debt") || lower.includes("bills") || lower.includes("afford")) {
    category = "Finances";
    stress_score = 0.82;
    is_stressor = true;
  } else if (lower.includes("work") || lower.includes("deadline") || lower.includes("boss") || lower.includes("job") || lower.includes("career") || lower.includes("manager")) {
    category = "Work/Career";
    stress_score = 0.78;
    is_stressor = true;
  } else if (lower.includes("exam") || lower.includes("study") || lower.includes("school") || lower.includes("grade") || lower.includes("homework")) {
    category = "Academics";
    stress_score = 0.68;
    is_stressor = true;
  } else if (lower.includes("family") || lower.includes("mom") || lower.includes("dad") || lower.includes("partner") || lower.includes("friend") || lower.includes("boyfriend") || lower.includes("girlfriend") || lower.includes("breakup")) {
    category = "Relationship";
    stress_score = 0.72;
    is_stressor = true;
  } else if (lower.includes("tired") || lower.includes("exhausted") || lower.includes("pain") || lower.includes("sick") || lower.includes("can't sleep")) {
    category = "Health";
    stress_score = 0.65;
    is_stressor = true;
  } else if (lower.includes("happy") || lower.includes("peace") || lower.includes("good") || lower.includes("great") || lower.includes("relaxed") || lower.includes("fun")) {
    category = "Wellbeing";
    stress_score = 0.12;
    is_stressor = false;
  }

  const simulated = {
    entry_id: 'mock-' + Math.random().toString(36).substring(2, 9),
    user_id: userId,
    date: new Date().toISOString(),
    transcript,
    category,
    stress_score,
    confidence: 0.91,
    similarity_group_id: null
  };

  if (!fallbackEntries[userId]) fallbackEntries[userId] = [];
  fallbackEntries[userId].push(simulated);
  return simulated;
}

function audioFilenameForBlob(audioBlob) {
  const mime = (audioBlob?.type || '').toLowerCase();
  if (mime.includes('mp4') || mime.includes('m4a')) return 'checkin.mp4';
  if (mime.includes('ogg')) return 'checkin.ogg';
  if (mime.includes('wav')) return 'checkin.wav';
  return 'checkin.webm';
}

export async function submitAudioEntry(userId, audioBlob) {
  if (!audioBlob || audioBlob.size === 0) {
    throw new Error('No audio was captured. Please try speaking into your microphone again.');
  }

  const formData = new FormData();
  formData.append('audio', audioBlob, audioFilenameForBlob(audioBlob));

  const res = await fetch(`${BASE_URL}/entries/audio`, {
    method: 'POST',
    headers: authHeaders(),
    body: formData,
    signal: AbortSignal.timeout(60000),
  });

  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    throw new Error(errData.detail || `Audio transcription failed (HTTP ${res.status}).`);
  }

  return await res.json();
}

export async function fetchUserEntries(userId) {
  try {
    const res = await fetch(`${BASE_URL}/users/${encodeURIComponent(userId)}/entries`, {
      headers: authHeaders(),
      signal: AbortSignal.timeout(2500),
    });
    if (res.ok) return await res.json();
  } catch (e) {
    // fallback
  }
  return fallbackEntries[userId] || [];
}

export async function fetchUserThreads(userId) {
  try {
    const res = await fetch(`${BASE_URL}/users/${encodeURIComponent(userId)}/threads`, {
      headers: authHeaders(),
      signal: AbortSignal.timeout(2500),
    });
    if (res.ok) return await res.json();
  } catch (e) {
    // fallback
  }

  if (userId === 'demo_escalating') {
    return [{
      category: "Work/Career",
      trend: "escalating",
      severity: "high",
      entry_count: 5,
      latest_score: 0.83,
      current_decay_score: 0.742,
      active_stressor_count: 2
    }];
  } else if (userId === 'demo_improving') {
    return [{
      category: "Family",
      trend: "improving",
      severity: "low",
      entry_count: 4,
      latest_score: 0.22,
      current_decay_score: 0.315,
      active_stressor_count: 1
    }];
  } else if (userId === 'demo_flagged') {
    return [{
      category: "Mental Health",
      trend: "escalating",
      severity: "flagged",
      entry_count: 1,
      latest_score: 0.96,
      current_decay_score: 0.960,
      active_stressor_count: 1
    }];
  }
  return [];
}

export async function fetchUserOverview(userId) {
  try {
    const res = await fetch(`${BASE_URL}/users/${encodeURIComponent(userId)}/overview`, {
      headers: authHeaders(),
      signal: AbortSignal.timeout(2500),
    });
    if (res.ok) return await res.json();
  } catch (e) {
    // fallback
  }

  return {
    user_id: userId,
    wellbeing_label: userId === 'demo_flagged' ? "We're concerned about you — please reach out for help" : (userId === 'demo_escalating' ? "You seem to be going through a lot right now" : "Things look steady today"),
    active_area_count: 2,
    primary_area: "Work/Career",
    trend_summary: userId === 'demo_improving' ? "Things have been getting a little easier recently" : "Stress has been building over the past week",
    show_crisis_resources: userId === 'demo_flagged',
    entry_count_last_14_days: 5
  };
}

export async function fetchUserReport(userId, period = "last 14 days") {

  try {
    const res = await fetch(`${BASE_URL}/users/${encodeURIComponent(userId)}/report?period=${encodeURIComponent(period)}`, {
      headers: authHeaders(),
      signal: AbortSignal.timeout(2500),
    });
    if (res.ok) return await res.json();
  } catch (e) {
    // fallback
  }

  const isFlagged = userId === 'demo_flagged';
  const isEscalating = userId === 'demo_escalating';

  return {
    anonymous_id: userId,
    period,
    stressors: await fetchUserThreads(userId),
    overall_severity: isFlagged ? "flagged" : (isEscalating ? "high" : "low"),
    overall_decay_score: isFlagged ? 0.96 : (isEscalating ? 0.742 : 0.315),
    crisis_resources_shown: isFlagged
  };
}

export async function fetchTherapists(userId, category = "Work/Career", options = {}) {
  const { preferred_mode = "any", gender = "any", sliding_scale = null, insurance = "any", lat = null, lng = null, max_distance_km = 50 } = options;
  const params = new URLSearchParams();
  if (preferred_mode && preferred_mode !== 'any') params.append('preferred_mode', preferred_mode);
  if (gender && gender !== 'any') params.append('gender', gender);
  if (sliding_scale != null) params.append('sliding_scale', sliding_scale);
  if (insurance && insurance !== 'any') params.append('insurance', insurance);
  if (lat != null) params.append('lat', lat);
  if (lng != null) params.append('lng', lng);
  if (max_distance_km) params.append('max_distance_km', max_distance_km);

  const queryString = params.toString() ? `?${params.toString()}` : '';
  const url = `${BASE_URL}/users/${encodeURIComponent(userId)}/therapists/${encodeURIComponent(category)}${queryString}`;


  try {
    const res = await fetch(url, { headers: authHeaders(), signal: AbortSignal.timeout(3000) });
    if (res.ok) return await res.json();
  } catch (e) {
    console.warn('Backend therapists endpoint unavailable, using simulated data:', e.message);
  }

  return [
    {
      id: "th_ananya",
      name: "Dr. Ananya Sharma, Ph.D.",
      title: "Licensed Clinical Psychologist (12 yrs exp)",
      specialty: category,
      tier: "intensive",
      modes: ["online", "offline"],
      address: "Indiranagar 100ft Road, Bengaluru, Karnataka 560038",
      city: "Bengaluru",
      phone: "+91 80 5550 1422",
      rating: 4.9,
      review_count: "124 mindful reviews",
      next_available: "Tomorrow at 2:00 PM",
      price: "₹1,500 / session",
      gender: "female",
      insurances: ["Star Health", "HDFC ERGO", "Out-of-pocket"],
      sliding_scale: true,
      avatar_url: "https://images.unsplash.com/photo-1573496359142-b8d87734a5a2?w=160&auto=format&fit=crop&q=80",
      bio: "Specializes in workplace burnout, somatic grounding, CBT boundary restructuring, and chronic fatigue restoration."
    },
    {
      id: "th_rohit",
      name: "Rohit Varma, M.Phil, RCI Reg.",
      title: "Mindfulness & High-Stress Dynamics (8 yrs exp)",
      specialty: category,
      tier: "standard",
      modes: ["online", "offline"],
      address: "Bandra West, Hill Road, Mumbai, Maharashtra 400050",
      city: "Mumbai",
      phone: "+91 22 4440 9811",
      rating: 4.8,
      review_count: "89 reviews",
      next_available: "Thursday at 10:30 AM",
      price: "₹1,200 / session",
      gender: "male",
      insurances: ["Care Health", "Out-of-pocket"],
      sliding_scale: true,
      avatar_url: "https://images.unsplash.com/photo-1560250097-0b93528c311a?w=160&auto=format&fit=crop&q=80",
      bio: "Focuses on high-stakes career dynamics, mindfulness, and cognitive boundary restructuring."
    },
    {
      id: "th_priya",
      name: "Priya Menon, MSW, LCSW",
      title: "Holistic Stress & Somatic Therapist (10 yrs exp)",
      specialty: category,
      tier: "standard",
      modes: ["online"],
      address: "Telehealth / Remote Consultation across India",
      city: "Online",
      phone: "+91 80 6670 2345",
      rating: 5.0,
      review_count: "96 reviews",
      next_available: "Friday at 4:00 PM",
      price: "₹1,000 / session",
      gender: "female",
      insurances: ["ICICI Lombard", "Out-of-pocket"],
      sliding_scale: true,
      avatar_url: "https://images.unsplash.com/photo-1580489944761-15a19d654956?w=160&auto=format&fit=crop&q=80",
      bio: "Holistic somatic therapist certified in nervous system restoration and tension de-escalation."
    }
  ];
}


export async function deleteUserData(userId) {
  try {
    const res = await fetch(`${BASE_URL}/users/${encodeURIComponent(userId)}/entries`, {
      method: 'DELETE',
      headers: authHeaders(),
    });
    if (res.ok) {
      delete fallbackEntries[userId];
      return true;
    }
  } catch (e) {
    delete fallbackEntries[userId];
    return true;
  }
  return false;
}

// ─── Account & Auth Management ──────────────────────────────────────────────

// In-memory fallback accounts for offline demo mode
const fallbackAccounts = {
  demo_escalating: { user_id: 'demo_escalating', display_name: 'Alex Rivera', role: 'patient', email: 'alex@example.com' },
  demo_improving: { user_id: 'demo_improving', display_name: 'Jordan Taylor', role: 'patient', email: 'jordan@example.com' },
  demo_flagged: { user_id: 'demo_flagged', display_name: 'Sam Harper', role: 'patient', email: 'sam@example.com' },
  th_chen: { user_id: 'th_chen', display_name: 'Dr. Amara Chen', role: 'therapist', email: 'amara.chen@clinic.org' }
};

export async function createAccount(userId, displayName, role = 'patient', email = null, password = '') {
  const res = await fetch(`${BASE_URL}/accounts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      user_id: userId,
      display_name: displayName,
      role: role,
      email: email || undefined,
      password: password,
    }),
    signal: AbortSignal.timeout(5000),
  });
  if (res.ok) {
    const data = await res.json();
    if (data.access_token) setAuthToken(data.access_token);
    return data.account || data;
  }
  if (res.status === 409) {
    throw new Error(`User ID "${userId}" is already registered. Please sign in or use another username.`);
  }
  const errData = await res.json().catch(() => ({}));
  throw new Error(errData.detail || 'Failed to create account.');
}

export async function loginAccount(userId, password) {
  const res = await fetch(`${BASE_URL}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ user_id: userId, password }),
    signal: AbortSignal.timeout(5000),
  });
  if (res.ok) {
    const data = await res.json();
    if (data.access_token) setAuthToken(data.access_token);
    return data.account || data;
  }
  const errData = await res.json().catch(() => ({}));
  throw new Error(errData.detail || 'Invalid user ID or password.');
}

export async function getAccount(userId) {
  const res = await fetch(`${BASE_URL}/accounts/${encodeURIComponent(userId)}`, {
    headers: authHeaders(),
    signal: AbortSignal.timeout(3000),
  });
  if (res.ok) {
    return await res.json();
  }
  const errData = await res.json().catch(() => ({}));
  throw new Error(errData.detail || 'Unable to load account. Please sign in again.');
}

export async function generateConsentCode(userId) {
  const res = await fetch(`${BASE_URL}/users/${encodeURIComponent(userId)}/consent-codes`, {
    method: 'POST',
    headers: authHeaders(),
    signal: AbortSignal.timeout(4000),
  });
  if (res.ok) return await res.json();
  const errData = await res.json().catch(() => ({}));
  throw new Error(errData.detail || 'Could not generate consent code.');
}

export async function patientLinkTherapist(patientId, therapistId) {
  const res = await fetch(
    `${BASE_URL}/users/${encodeURIComponent(patientId)}/therapists/${encodeURIComponent(therapistId)}/link`,
    {
      method: 'POST',
      headers: authHeaders(),
      signal: AbortSignal.timeout(4000),
    }
  );
  if (res.ok) return await res.json();
  const errData = await res.json().catch(() => ({}));
  throw new Error(errData.detail || 'Could not grant consent to this therapist.');
}

export async function listAllUsers() {
  try {
    const res = await fetch(`${BASE_URL}/admin/users`, {
      headers: authHeaders(),
      signal: AbortSignal.timeout(2000),
    });
    if (res.ok) {
      const data = await res.json();
      return data.user_ids || [];
    }
  } catch (e) {
    // fallback
  }
  return Object.keys(fallbackAccounts);
}

export async function getTherapistPatients(therapistId) {
  try {
    const res = await fetch(`${BASE_URL}/therapists/${encodeURIComponent(therapistId)}/patients`, {
      headers: authHeaders(),
      signal: AbortSignal.timeout(3000),
    });
    if (res.ok) return await res.json();
  } catch (e) {
    // fallback
  }

  return [];
}

export async function linkTherapistPatient(therapistId, patientId, consentCode) {
  const res = await fetch(
    `${BASE_URL}/therapists/${encodeURIComponent(therapistId)}/patients/${encodeURIComponent(patientId)}`,
    {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ consent_code: consentCode }),
      signal: AbortSignal.timeout(4000),
    }
  );
  if (res.ok) return await res.json();
  const errData = await res.json().catch(() => ({}));
  throw new Error(errData.detail || 'Invalid or expired patient consent code.');
}

export async function fetchTherapistPatientReport(therapistId, patientId) {
  const res = await fetch(
    `${BASE_URL}/therapists/${encodeURIComponent(therapistId)}/patients/${encodeURIComponent(patientId)}/report`,
    {
      headers: authHeaders(),
      signal: AbortSignal.timeout(3500),
    }
  );
  if (res.ok) return await res.json();
  const errData = await res.json().catch(() => ({}));
  throw new Error(errData.detail || 'Unable to load patient report.');
}

export async function fetchTherapistPatientEntries(therapistId, patientId) {
  const res = await fetch(
    `${BASE_URL}/therapists/${encodeURIComponent(therapistId)}/patients/${encodeURIComponent(patientId)}/entries`,
    {
      headers: authHeaders(),
      signal: AbortSignal.timeout(3000),
    }
  );
  if (res.ok) return await res.json();
  const errData = await res.json().catch(() => ({}));
  throw new Error(errData.detail || 'Unable to load patient entries.');
}
