"use client";

import { useEffect, useState, useRef } from "react";
import mqtt, { MqttClient } from "mqtt";
import { supabase } from "@/lib/supabase";
import {
  Pill,
  Clock,
  CheckCircle2,
  AlertCircle,
  Unlock,
  Wifi,
  WifiOff,
  History,
  Save,
  BarChart3,
} from "lucide-react";

type StatusData = {
  pagi: number;
  siang: number;
  malam: number;
  alarm: number; // 0 = standby, 1 = pagi, 2 = siang, 3 = malam
};

type LogItem = {
  id: number;
  sesi: string;
  status: string;
  created_at: string;
};

export default function DashboardPage() {
  const clientRef = useRef<MqttClient | null>(null);
  const [connected, setConnected] = useState(false);

  const [status, setStatus] = useState<StatusData>({
    pagi: 0,
    siang: 0,
    malam: 0,
    alarm: 0,
  });

  const [jadwal, setJadwal] = useState({
    p_h: 7,
    p_m: 0,
    s_h: 13,
    s_m: 0,
    m_h: 19,
    m_m: 0,
  });

  const [logs, setLogs] = useState<LogItem[]>([]);
  const [saving, setSaving] = useState(false);

  // Tambahan: Jam Live & Jadwal Berikutnya
  const [currentTime, setCurrentTime] = useState<string>("");
  const [nextSchedule, setNextSchedule] = useState<string>("-");

  // 1. Ambil data awal dari Supabase (Jadwal & Riwayat)
  const fetchInitialData = async () => {
    const { data: schedData } = await supabase.from("schedules").select("*");
    if (schedData && schedData.length > 0) {
      const updated = { ...jadwal };
      schedData.forEach((row) => {
        if (row.sesi === "Pagi") {
          updated.p_h = row.jam;
          updated.p_m = row.menit;
        } else if (row.sesi === "Siang") {
          updated.s_h = row.jam;
          updated.s_m = row.menit;
        } else if (row.sesi === "Malam") {
          updated.m_h = row.jam;
          updated.m_m = row.menit;
        }
      });
      setJadwal(updated);
    }

    const { data: logData } = await supabase
      .from("medication_logs")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(30);

    if (logData) setLogs(logData);
  };

  // 2. Koneksi MQTT over WebSocket (WSS)
  useEffect(() => {
    fetchInitialData();

    const client = mqtt.connect("wss://broker.emqx.io:8084/mqtt", {
      clientId: "Web-Dispenser-" + Math.random().toString(16).slice(2, 8),
    });
    clientRef.current = client;

    client.on("connect", () => {
      setConnected(true);
      client.subscribe("dispenser/unesa/status");
      client.subscribe("dispenser/unesa/event");
    });

    client.on("close", () => setConnected(false));

    client.on("message", async (topic, payload) => {
      try {
        const data = JSON.parse(payload.toString());

        if (topic === "dispenser/unesa/status") {
          setStatus(data);
        } else if (topic === "dispenser/unesa/event") {
          // Simpan otomatis ke Supabase saat ESP32 mengirim event
          const { error } = await supabase.from("medication_logs").insert([
            {
              sesi: data.sesi,
              status: data.status,
            },
          ]);
          if (!error) fetchInitialData();
        }
      } catch (err) {
        console.error("Payload MQTT tidak valid:", err);
      }
    });

    return () => {
      client.end();
    };
  }, []);

  // Tambahan: Update Jam Live & Hitung Jadwal Berikutnya setiap 1 detik
  useEffect(() => {
    const updateClock = () => {
      const now = new Date();
      setCurrentTime(
        now.toLocaleTimeString("id-ID", {
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
        })
      );

      const nowMin = now.getHours() * 60 + now.getMinutes();
      const listJadwal = [
        { nama: "Pagi", h: jadwal.p_h, m: jadwal.p_m },
        { nama: "Siang", h: jadwal.s_h, m: jadwal.s_m },
        { nama: "Malam", h: jadwal.m_h, m: jadwal.m_m },
      ].sort((a, b) => a.h * 60 + a.m - (b.h * 60 + b.m));

      const upcoming =
        listJadwal.find((j) => j.h * 60 + j.m > nowMin) || listJadwal[0];
      const hh = String(upcoming.h).padStart(2, "0");
      const mm = String(upcoming.m).padStart(2, "0");
      setNextSchedule(`${upcoming.nama} (${hh}:${mm})`);
    };

    updateClock();
    const timer = setInterval(updateClock, 1000);
    return () => clearInterval(timer);
  }, [jadwal]);

  // 3. Fungsi Buka Manual (Refill Mode)
  const handleOpenBox = (sesi: number) => {
    if (!clientRef.current || !connected) return;
    const payload = JSON.stringify({ cmd: "open", sesi });
    clientRef.current.publish("dispenser/unesa/control", payload);
  };

  // 4. Fungsi Simpan & Kirim Jadwal Baru
  const handleSaveSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);

    // Update ke Supabase
    await Promise.all([
      supabase
        .from("schedules")
        .update({ jam: jadwal.p_h, menit: jadwal.p_m })
        .eq("sesi", "Pagi"),
      supabase
        .from("schedules")
        .update({ jam: jadwal.s_h, menit: jadwal.s_m })
        .eq("sesi", "Siang"),
      supabase
        .from("schedules")
        .update({ jam: jadwal.m_h, menit: jadwal.m_m })
        .eq("sesi", "Malam"),
    ]);

    // Kirim langsung ke ESP32 via MQTT
    if (clientRef.current && connected) {
      clientRef.current.publish(
        "dispenser/unesa/schedule",
        JSON.stringify(jadwal)
      );
    }

    setSaving(false);
    alert("Jadwal berhasil disimpan & dikirim ke alat!");
  };

  // Tambahan: Hitung Statistik & Data Grafik Kepatuhan
  const totalLogs = logs.length;
  const totalDiambil = logs.filter((l) => l.status === "Diambil").length;
  const kepatuhanPersen =
    totalLogs > 0 ? Math.round((totalDiambil / totalLogs) * 100) : 0;

  const chartData = ["Pagi", "Siang", "Malam"].map((sesi) => {
    const perSesi = logs.filter((l) => l.sesi === sesi);
    const diambil = perSesi.filter((l) => l.status === "Diambil").length;
    const terlewat = perSesi.length - diambil;
    const persen =
      perSesi.length > 0 ? Math.round((diambil / perSesi.length) * 100) : 0;
    return { sesi, diambil, terlewat, total: perSesi.length, persen };
  });

  const boxes = [
    { id: 1, name: "Kotak Pagi", stock: status.pagi, active: status.alarm === 1 },
    { id: 2, name: "Kotak Siang", stock: status.siang, active: status.alarm === 2 },
    { id: 3, name: "Kotak Malam", stock: status.malam, active: status.alarm === 3 },
  ];

  return (
    <main className="min-h-screen bg-slate-50 text-slate-800 p-4 md:p-8">
      <div className="max-w-5xl mx-auto space-y-6">
        {/* Header */}
        <header className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-white p-5 rounded-2xl shadow-sm border border-slate-200">
          <div className="flex items-center gap-3">
            <div className="p-3 bg-blue-600 text-white rounded-xl">
              <Pill className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-xl font-bold">Smart Medicine Dispenser</h1>
              <p className="text-sm text-slate-500">
                Monitoring & Kontrol 3 Kotak Obat (Pagi, Siang, Malam)
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-sm">
            {/* Jam Live */}
            <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-slate-100 text-slate-700 font-mono font-semibold">
              <Clock className="w-4 h-4 text-slate-500" />
              {currentTime || "--:--:--"}
            </div>

            {/* Jadwal Berikutnya */}
            <div className="inline-flex items-center px-3 py-1.5 rounded-full bg-blue-50 text-blue-700 font-medium">
              Berikutnya: <span className="font-bold ml-1">{nextSchedule}</span>
            </div>

            {/* Status MQTT */}
            <div
              className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-full font-medium ${
                connected
                  ? "bg-emerald-100 text-emerald-700"
                  : "bg-rose-100 text-rose-700"
              }`}
            >
              {connected ? <Wifi className="w-4 h-4" /> : <WifiOff className="w-4 h-4" />}
              {connected ? "MQTT Terhubung" : "Terputus"}
            </div>
          </div>
        </header>

        {/* Kartu Status 3 Kotak & Tombol Refill */}
        <section className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {boxes.map((box) => (
            <div
              key={box.id}
              className={`bg-white p-5 rounded-2xl shadow-sm border-2 transition ${
                box.active ? "border-rose-500 ring-2 ring-rose-200" : "border-slate-200"
              }`}
            >
              <div className="flex items-center justify-between mb-3">
                <h2 className="font-semibold text-lg">{box.name}</h2>
                {box.active && (
                  <span className="text-xs font-bold px-2 py-1 bg-rose-100 text-rose-600 rounded-full animate-pulse">
                    ALARM AKTIF
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2 mb-5">
                {box.stock === 1 ? (
                  <span className="inline-flex items-center gap-1.5 text-sm font-medium text-emerald-700 bg-emerald-50 px-3 py-1 rounded-lg">
                    <CheckCircle2 className="w-4 h-4" /> Obat Terisi
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1.5 text-sm font-medium text-amber-700 bg-amber-50 px-3 py-1 rounded-lg">
                    <AlertCircle className="w-4 h-4" /> Kotak Kosong
                  </span>
                )}
              </div>

              <button
                onClick={() => handleOpenBox(box.id)}
                disabled={!connected}
                className="w-full flex items-center justify-center gap-2 py-2.5 px-4 bg-slate-900 hover:bg-slate-800 disabled:bg-slate-300 text-white text-sm font-medium rounded-xl transition cursor-pointer"
              >
                <Unlock className="w-4 h-4" />
                Buka Manual (Refill)
              </button>
            </div>
          ))}
        </section>

        {/* Form Pengaturan Jadwal */}
        <section className="bg-white p-6 rounded-2xl shadow-sm border border-slate-200">
          <div className="flex items-center gap-2 mb-4">
            <Clock className="w-5 h-5 text-blue-600" />
            <h2 className="text-lg font-semibold">Pengaturan Jadwal Minum Obat</h2>
          </div>

          <form onSubmit={handleSaveSchedule} className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {/* Pagi */}
            <div className="p-4 bg-slate-50 rounded-xl border border-slate-200">
              <label className="block text-sm font-semibold mb-2">Jadwal Pagi</label>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min={0}
                  max={23}
                  value={jadwal.p_h}
                  onChange={(e) => setJadwal({ ...jadwal, p_h: Number(e.target.value) })}
                  className="w-full p-2 border rounded-lg bg-white text-center"
                />
                <span>:</span>
                <input
                  type="number"
                  min={0}
                  max={59}
                  value={jadwal.p_m}
                  onChange={(e) => setJadwal({ ...jadwal, p_m: Number(e.target.value) })}
                  className="w-full p-2 border rounded-lg bg-white text-center"
                />
              </div>
            </div>

            {/* Siang */}
            <div className="p-4 bg-slate-50 rounded-xl border border-slate-200">
              <label className="block text-sm font-semibold mb-2">Jadwal Siang</label>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min={0}
                  max={23}
                  value={jadwal.s_h}
                  onChange={(e) => setJadwal({ ...jadwal, s_h: Number(e.target.value) })}
                  className="w-full p-2 border rounded-lg bg-white text-center"
                />
                <span>:</span>
                <input
                  type="number"
                  min={0}
                  max={59}
                  value={jadwal.s_m}
                  onChange={(e) => setJadwal({ ...jadwal, s_m: Number(e.target.value) })}
                  className="w-full p-2 border rounded-lg bg-white text-center"
                />
              </div>
            </div>

            {/* Malam */}
            <div className="p-4 bg-slate-50 rounded-xl border border-slate-200">
              <label className="block text-sm font-semibold mb-2">Jadwal Malam</label>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min={0}
                  max={23}
                  value={jadwal.m_h}
                  onChange={(e) => setJadwal({ ...jadwal, m_h: Number(e.target.value) })}
                  className="w-full p-2 border rounded-lg bg-white text-center"
                />
                <span>:</span>
                <input
                  type="number"
                  min={0}
                  max={59}
                  value={jadwal.m_m}
                  onChange={(e) => setJadwal({ ...jadwal, m_m: Number(e.target.value) })}
                  className="w-full p-2 border rounded-lg bg-white text-center"
                />
              </div>
            </div>

            <div className="md:col-span-3 flex justify-end">
              <button
                type="submit"
                disabled={saving}
                className="inline-flex items-center gap-2 px-6 py-2.5 bg-blue-600 hover:bg-blue-700 text-white font-medium rounded-xl transition cursor-pointer"
              >
                <Save className="w-4 h-4" />
                {saving ? "Menyimpan..." : "Simpan & Sinkronkan ke Alat"}
              </button>
            </div>
          </form>
        </section>

        {/* Evaluasi & Grafik Kepatuhan */}
        <section className="bg-white p-6 rounded-2xl shadow-sm border border-slate-200">
          <div className="flex flex-wrap items-center justify-between gap-4 mb-5">
            <div className="flex items-center gap-2.5">
              <BarChart3 className="w-5 h-5 text-emerald-600" />
              <div>
                <h2 className="text-lg font-semibold">Evaluasi Kepatuhan Minum Obat</h2>
                <p className="text-sm text-slate-500">
                  Ringkasan perbandingan obat diambil vs masih ada per sesi
                </p>
              </div>
            </div>

            <div className="flex items-center gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2">
              <div>
                <p className="text-xs font-medium text-emerald-700">Tingkat Kepatuhan</p>
                <p className="text-2xl font-bold text-emerald-600">{kepatuhanPersen}%</p>
              </div>
              <div className="border-l border-emerald-200 pl-3 text-right text-xs text-slate-600">
                <p>Diambil: <b>{totalDiambil}</b></p>
                <p>Total Log: <b>{totalLogs}</b></p>
              </div>
            </div>
          </div>

          <div className="space-y-4">
            {chartData.map((item) => (
              <div key={item.sesi}>
                <div className="flex justify-between text-sm mb-1">
                  <span className="font-semibold text-slate-700">Sesi {item.sesi}</span>
                  <span className="text-slate-500">
                    {item.diambil} Diambil • {item.terlewat} Masih Ada ({item.persen}%)
                  </span>
                </div>
                <div className="h-3.5 w-full overflow-hidden rounded-full bg-slate-100">
                  <div
                    className="h-full rounded-full bg-emerald-500 transition-all duration-500"
                    style={{ width: `${item.persen}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* Tabel Riwayat Kepatuhan */}
        <section className="bg-white p-6 rounded-2xl shadow-sm border border-slate-200">
          <div className="flex items-center gap-2 mb-4">
            <History className="w-5 h-5 text-blue-600" />
            <h2 className="text-lg font-semibold">Riwayat Pengambilan Obat</h2>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-slate-600 border-b">
                <tr>
                  <th className="py-3 px-4">Waktu</th>
                  <th className="py-3 px-4">Sesi</th>
                  <th className="py-3 px-4">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {logs.length === 0 ? (
                  <tr>
                    <td colSpan={3} className="py-6 text-center text-slate-400">
                      Belum ada riwayat pengambilan obat.
                    </td>
                  </tr>
                ) : (
                  logs.map((log) => (
                    <tr key={log.id}>
                      <td className="py-3 px-4">
                        {new Date(log.created_at).toLocaleString("id-ID")}
                      </td>
                      <td className="py-3 px-4 font-medium">{log.sesi}</td>
                      <td className="py-3 px-4">
                        <span
                          className={`px-2.5 py-1 rounded-full text-xs font-medium ${
                            log.status === "Diambil"
                              ? "bg-emerald-100 text-emerald-700"
                              : "bg-rose-100 text-rose-700"
                          }`}
                        >
                          {log.status}
                        </span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </main>
  );
}