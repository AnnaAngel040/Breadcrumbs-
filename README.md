#  Breadcrumbs

> **A gentle, privacy-preserving mental health decompression companion with intelligent clinical triage.**

Breadcrumbs bridges the gap between daily emotional decompression and professional mental health care. It features a strict dual-sided architecture:
1. **Patient Sanctuary**: A comforting, zero-judgment voice or text check-in space with gentle framing (**no clinical stress scores or anxiety-inducing metrics are exposed to the patient**).
2. **Clinician Workspace**: An evidence-based diagnostic platform providing longitudinal stress tracking, semantic topic sub-clustering, and A4 clinical assessment reports for licensed therapists.

---

##  Key Features

* 🎙️ **Offline Voice Check-in**: Speech-to-text powered locally by **OpenAI Whisper** on CPU with zero cloud latency and no external data leakage.
* 📈 **Mathematical Time-Decay Stress Dynamics**: Weights historical check-ins with a **7-day half-life exponential decay** ($w(t) = e^{-0.099 \cdot \Delta\text{days}}$) so recent events take precedence while capturing recovery trajectories.
* 🧩 **Semantic Similarity Sub-Clustering**: Uses `sentence-transformers` (`all-MiniLM-L6-v2`) embeddings and cosine similarity ($\theta = 0.65$) to partition broad categories into isolated micro-stressor threads (e.g. `Work/Career #1` for boss conflict vs. `Work/Career #2` for job hunt).
* 🛡️ **Acute Crisis Interception**: Immediate safety-net detection that surfaces verified 24/7 crisis helplines (KIRAN, Vandrevala Foundation) upon detecting severe distress keywords.
* 📄 **A4 Diagnostic Clinical Reports**: Generates printable/exportable clinical assessment documents featuring continuous SVG stress curves, triage severity tiers, and NLP-extracted root triggers.
* 🤝 **Therapist Matching Engine**: Matches patients to certified practitioners based on stress taxonomy alignment, modality preferences, and Haversine geographic distance.

---

## 🏗️ Tech Stack

* **Frontend**: React 18, React Native for Web, Vite, Lucide Icons
* **Backend**: FastAPI, Uvicorn, Python 3.10+, SQLite
* **Machine Learning & NLP**:
  * **Speech-to-Text**: `openai-whisper` (`tiny`/`base` on CPU) + `imageio-ffmpeg`
  * **Semantic Embeddings**: `sentence-transformers` (`all-MiniLM-L6-v2`)
  * **Binary Stress Classifier**: Fine-tuned DistilBERT / Scikit-Learn + VADER linguistic intensity fusion
  * **Local LLM Reasoning (Optional)**: Ollama (`llama3.2:1b`) with deterministic keyword fallbacks

---

## 🚀 Quick Start

### 1. Prerequisites
* Python 3.10+
* Node.js 18+ and npm

---

### 2. Backend Setup

```bash
# Navigate to backend directory
cd backend

# Install Python dependencies
pip install -r requirements.txt

# Run backend server (FastAPI)
python -m uvicorn app.main:app --reload --port 8000
```
> API available at: **`http://127.0.0.1:8000`**  
> Interactive Docs: **`http://127.0.0.1:8000/docs`**

---

### 3. Frontend Setup

```bash
# Open a new terminal and navigate to frontend
cd frontend

# Install dependencies
npm install

# Start development server
npm run dev
```
> App available at: **`http://localhost:5173/`**

---

### 4. Running Backend Tests

```bash
cd backend
python -m pytest test_logic.py test_similarity_threading.py -v
```

---

## 📐 System Architecture

```
[ Patient Voice / Text Reflection ]
                │
                ▼
   [ Local Whisper Transcription ]
                │
                ▼
   [ Ingestion & Safety Pipeline ]
     ├── 1. Acute Crisis Interceptor (Regex Safety Net)
     ├── 2. Binary Stress Model (DistilBERT / Heuristics)
     ├── 3. Sentiment Intensity Fusion (VADER Modifiers)
     └── 4. Domain & Root Trigger Taxonomy (8 Canonical Categories)
                │
                ▼
     [ SQLite Local Database ]
                │
                ▼
   [ Longitudinal Analytics Engine ]
     ├── Exponential Time-Decay (Half-Life = 7 Days)
     ├── Semantic Sub-Clustering (all-MiniLM-L6-v2)
     └── Trajectory Calculation (Escalating / Improving / Stable)
                │
                ▼
   [ Clinician Workspace & A4 Report ]
```

---

## 🔒 Privacy & Offline-First Guarantee
* **100% Local Inference**: All AI models (Whisper, DistilBERT, Sentence-Transformers) execute locally on CPU.
* **Confidentiality by Design**: Eliminates unnecessary transcript exposure, surfacing structured clinical trends to authorized clinicians while protecting patient privacy.
