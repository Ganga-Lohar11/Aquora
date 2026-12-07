# AQUORA — Intelligent Water Demand Forecasting & Shortage Risk Intelligence Platform

**Tagline:** Predict Smarter. Distribute Better. Waste Less.

---

## 1. Project Overview

**AQUORA** is a full-stack, schema-adaptive water-management decision-support platform built for municipal water administrators and locality-level water operators. It ingests real-world CSV datasets without assuming fixed column names, generates data-quality and profiling audits, trains and evaluates multiple chronological forecasting models, provides SHAP and component-based explainability, assesses shortage risk strictly when supply data exists, and supports scenario simulation and live forecast drift monitoring.

### Key Design Principles
- **Zero Hardcoded Data:** All KPIs, charts, forecasts, and risk labels are computed dynamically from uploaded CSVs.
- **Zero Fabrication:** Missing supply data disables shortage volume calculations rather than inventing supply numbers; missing timestamps disable time-series forecasting rather than fabricating dates; missing coordinates disable geographic maps.
- **Chronological Integrity:** Strictly chronological Train / Validation / Test splits with training-only imputation fitting to prevent time-series data leakage.

---

## 2. Features

1. **Data Center:** Multi-CSV upload, workspace sample import, automatic semantic column detection, manual column-mapping overrides, missing/duplicate/entity-key collision & IQR outlier detection, interactive cleaning pipeline, cleaned CSV & JSON quality report downloads, and safe join-key compatibility inspection.
2. **Water Consumption Analytics:** Dynamic KPIs, interactive historical trend charts, seasonal/weekly breakdowns (when dataset frequency supports them), cross-sectional rankings (for snapshot datasets), and date-range + locality filters.
3. **AI Demand Forecasting:** Compares Seasonal Naive, ARIMA, SARIMA (sub-annual cycles), Random Forest (Univariate & Multivariate), and XGBoost (Univariate & Multivariate); conditionally checks LSTM applicability (`>= 60` observations); selects the best model by validation RMSE; produces 7-, 15-, and 30-period forecasts with 95% statistical prediction intervals.
4. **Water Shortage Risk Intelligence:** Computes $\text{Estimated Shortage} = \max(0, \text{Predicted Demand} - \text{Available Supply})$ and classifies risk into **Normal**, **Moderate**, **High**, and **Critical** using administrator-configurable thresholds.
5. **Locality Intelligence:** Cross-locality rankings, growth comparison, per-connection efficiency (when connection counts exist), and search.
6. **Explainable AI:** `shap.TreeExplainer` feature attributions for tree models and statistical component explanations for ARIMA/SARIMA/Seasonal Naive.
7. **What-If Simulation Lab:** Distinguishes `model_based` weather simulations (only when timestamps + weather features exist) from `mathematical_scenario` demand/supply stress tests, with explicit assumptions.
8. **Smart Conservation Recommendations:** Actionable guidance linked directly to computed demand shifts, peak periods, and shortage metrics.
9. **Model Intelligence Center & Monitoring:** Chronological validation/test comparison (`MAE`, `RMSE`, `MAPE`, `WAPE`), Actual-vs-Predicted plots, live actuals submission, drift flagging, and retraining recommendations.
10. **Grounded Natural Language Assistant:** Queries backend analytics and forecast records directly (uses OpenAI API when `OPENAI_API_KEY` is configured, otherwise deterministic rule-based grounding).

---

## 3. Technology Stack

- **Frontend:** React 18, TypeScript, Vite, Tailwind CSS, Recharts, Lucide Icons, Framer Motion
- **Backend:** Python 3.12, FastAPI, Uvicorn, Pydantic v2, Swagger/OpenAPI
- **Data & ML:** Pandas, NumPy, Scikit-learn, Statsmodels (ARIMA/SARIMA), XGBoost, SHAP
- **Database & Auth:** SQLAlchemy, Alembic, PostgreSQL (`psycopg2-binary`) with SQLite local quickstart fallback, bcrypt password hashing, JWT authentication

---

## 4. Architecture

```text
React + TypeScript SPA (Vercel / Vite)
        │  REST + JWT Bearer
        ▼
FastAPI Backend (Render / Uvicorn)
  ├── auth.py          -> Registration, Login, Stress Thresholds
  ├── datasets.py      -> CSV Ingestion, Profiling, Mapping, Cleaning, Join Analyzer
  ├── analytics.py     -> Filtered Analytics, Locality Rankings, Water Stress
  ├── forecasts.py     -> Chronological ML Pipeline & Forecast Persistence
  └── intelligence.py  -> Overview, Simulation Lab, Monitoring, NL Assistant
        │
        ▼
PostgreSQL / SQLite (SQLAlchemy + Alembic Migrations)
```

---

## 5. Folder Structure

```text
.
├── .env.example
├── docker-compose.yml
├── render.yaml
├── cleaned_global_water_consumption.csv
├── Water_Consumption_Data_Nov_25_2.csv
├── backend/
│   ├── alembic.ini
│   ├── alembic/
│   ├── Dockerfile
│   ├── pytest.ini
│   ├── requirements.txt
│   ├── tests/
│   │   └── test_aquora.py
│   └── app/
│       ├── main.py
│       ├── core/          # config, logging, bcrypt/JWT security
│       ├── db/            # SQLAlchemy engine & ORM models
│       ├── schemas/       # Pydantic request/response contracts
│       ├── services/      # data_pipeline, analytics_service, forecasting_engine,
│       │                  # simulation_service, monitoring_service, assistant_service
│       └── api/routes/    # FastAPI endpoints
└── frontend/
    ├── package.json
    ├── tailwind.config.js
    ├── vercel.json
    ├── vite.config.ts
    └── src/
        ├── App.tsx
        ├── api/client.ts
        ├── types/aquora.ts
        └── components/
```

---

## 6. Installation Instructions

1. Clone the repository and copy `.env.example` to `.env`:
   ```bash
   cp .env.example .env
   ```
2. Update `JWT_SECRET_KEY` and (for PostgreSQL) `DATABASE_URL` in `.env`.

---

## 7. Backend Setup

```bash
cd backend
python -m venv .venv
# Windows PowerShell:
.\.venv\Scripts\Activate.ps1
# macOS/Linux:
# source .venv/bin/activate

pip install -r requirements.txt
uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
```

FastAPI Swagger documentation is served at `http://localhost:8000/docs`.

---

## 8. Frontend Setup

```bash
cd frontend
npm install
npm run dev
```

The Vite dev server starts at `http://localhost:5173` and proxies `/api` requests to `http://127.0.0.1:8000`.

---

## 9. Database Setup

- **Local Quickstart:** Leave `DATABASE_URL` unset or pointing to `sqlite:///./aquora.db`; tables are automatically created on startup.
- **PostgreSQL:** Start PostgreSQL (e.g., `docker compose up -d db`), set `DATABASE_URL=postgresql+psycopg2://aquora:aquora_dev_password@localhost:5432/aquora`, and run Alembic migrations from `backend/`:
  ```bash
  alembic revision --autogenerate -m "initial schema"
  alembic upgrade head
  ```

---

## 10. Dataset Requirements

AQUORA works with any UTF-8 CSV containing a numeric consumption/demand column. Two sample datasets are included in the root directory:
- `cleaned_global_water_consumption.csv` — 500 rows, 20 countries, 2000–2024 annual data (`yearly` frequency, supports forecasting and rainfall simulation; lacks water supply volume so shortage quantities are disabled).
- `Water_Consumption_Data_Nov_25_2.csv` — 202 municipal ward snapshot rows (`snapshot` frequency without timestamps; supports ward analytics, outlier/duplicate detection, and locality comparisons, while time-series forecasting is gracefully disabled).

---

## 11. How to Run Forecasting

1. Sign in or register an operator account in the web UI.
2. Open **Data Center** and upload a CSV (or click **Import** on `cleaned_global_water_consumption.csv`).
3. Verify detected columns under **Column Mapping** if needed.
4. Navigate to **Demand Forecasting**, select a horizon (`7`, `15`, or `30` periods) and optional locality, and click **Generate AI Forecast**.
5. Inspect the selected model, 95% intervals, SHAP/component explainability, and **Model Intelligence** metrics.

---

## 12. How to Run Tests

From `backend/`:
```bash
pytest -v
```

From `frontend/`:
```bash
npm run build
```

---

## 13. Deployment Instructions

- **Backend & PostgreSQL (Render):** Connect the repository to Render using `render.yaml`. Set `CORS_ORIGINS` to your deployed Vercel frontend URL.
- **Frontend (Vercel):** Set the Vercel project root directory to `frontend`, build command `npm run build`, output directory `dist`, and environment variable `VITE_API_BASE_URL=https://<your-render-service>.onrender.com/api/v1`.
- **Docker Compose:** Run `docker compose up --build` for containerized PostgreSQL + FastAPI + Nginx frontend.
