import { useEffect, useState } from "react";
import { Capacitor } from "@capacitor/core";
import {
  clearSession,
  fetchServerWorkHours,
  getSavedAgent,
  getTrackingFlag,
  loginAgent,
  type AgentInfo,
} from "./api";
import { startTracking, stopTracking, type TrackerPoint } from "./tracker";
import { DEFAULT_WORK_HOURS, workHoursLabel, type ServerWorkHours } from "./workHours";

export function App() {
  const [agent, setAgent] = useState<AgentInfo | null>(null);
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [tracking, setTracking] = useState(false);
  const [point, setPoint] = useState<TrackerPoint | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [workHours, setWorkHours] = useState<ServerWorkHours>(DEFAULT_WORK_HOURS);

  useEffect(() => {
    void (async () => {
      const [saved, wasTracking, wh] = await Promise.all([
        getSavedAgent(),
        getTrackingFlag(),
        fetchServerWorkHours(),
      ]);
      setWorkHours(wh);
      if (saved) {
        setAgent(saved);
        if (wasTracking) {
          setTracking(true);
          try {
            await startTracking(setPoint, setError, setWorkHours);
          } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
            setTracking(false);
          }
        }
      }
    })();
  }, []);

  async function onLogin(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await loginAgent(login, password);
      setAgent(res.agent);
      setPassword("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Kirishda xato");
    } finally {
      setBusy(false);
    }
  }

  async function onStart() {
    setError(null);
    setBusy(true);
    try {
      await startTracking(setPoint, setError, setWorkHours);
      setTracking(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "GPS yoqilmadi");
    } finally {
      setBusy(false);
    }
  }

  async function onStop() {
    setBusy(true);
    try {
      await stopTracking();
      setTracking(false);
    } finally {
      setBusy(false);
    }
  }

  async function onLogout() {
    setBusy(true);
    try {
      await stopTracking();
      await clearSession();
      setTracking(false);
      setAgent(null);
      setPoint(null);
    } finally {
      setBusy(false);
    }
  }

  if (!agent) {
    return (
      <div className="app">
        <div className="brand">
          <h1>Bordo Agent GPS</h1>
          <p>Smart Ombor — fon GPS kuzatuv</p>
        </div>
        <form className="card" onSubmit={onLogin}>
          <label>
            Agent logini
            <input
              type="text"
              value={login}
              onChange={(e) => setLogin(e.target.value)}
              autoCapitalize="none"
              autoComplete="username"
              required
            />
          </label>
          <label>
            Parol
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              required
            />
          </label>
          {error ? <p className="err">{error}</p> : null}
          <button className="btn btn-primary" type="submit" disabled={busy}>
            {busy ? "Kirilmoqda..." : "Kirish"}
          </button>
        </form>
      </div>
    );
  }

  return (
    <div className="app">
      <div className="brand">
        <h1>Bordo Agent GPS</h1>
        <p>{agent.fullName} · {agent.login}</p>
      </div>
      <div className="card">
        <div className="status">
          <span className={`pill ${tracking ? "live" : "off"}`}>
            {tracking ? "Fon kuzatuv yoqilgan" : "Kuzatuv o'chirilgan"}
          </span>
          {!Capacitor.isNativePlatform() ? (
            <span className="pill warn">Brauzer rejimi — fon ishlamaydi</span>
          ) : null}
          <p className="meta">{workHoursLabel(workHours)}</p>
          {point ? (
            <p className="coords">
              {point.lat.toFixed(6)}, {point.lng.toFixed(6)}
              {point.accuracy != null ? ` ±${Math.round(point.accuracy)}m` : ""}
            </p>
          ) : (
            <p className="meta">Hali joylashuv yuborilmagan</p>
          )}
          {error ? <p className="err">{error}</p> : null}
        </div>
        <div className="row">
          {tracking ? (
            <button className="btn btn-danger" type="button" disabled={busy} onClick={onStop}>
              To'xtatish
            </button>
          ) : (
            <button className="btn btn-ok" type="button" disabled={busy} onClick={onStart}>
              Kuzatuvni yoqish
            </button>
          )}
        </div>
        <p className="meta">
          Androidda «Joylashuv — har doim» ruxsatini bering. Xiaomi/Samsung/Huawei da avtoyuklash va batareya cheklovini o'chiring.
        </p>
        <button className="btn btn-primary" type="button" disabled={busy} onClick={onLogout}>
          Chiqish
        </button>
      </div>
    </div>
  );
}
