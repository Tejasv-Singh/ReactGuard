import { useState, useEffect, useCallback, useRef } from "react";
import {
  createPublicClient,
  createWalletClient,
  http,
  custom,
  formatUnits,
  parseUnits,
  getContract,
} from "viem";
import { somniaTestnet } from "./lib/chain";
import { ORACLE_ABI, LENDING_ABI, GUARDIAN_ABI, TOKENS, TOKEN_NAMES } from "./lib/abis";

// ─── Types ────────────────────────────────────────────────────────────────────

interface Position {
  user: string;
  collateral: bigint;
  debt: bigint;
  collateralToken: string;
  healthFactor: number;
  active: boolean;
}

interface LiveEvent {
  id: string;
  type: "price" | "liquidation" | "risk" | "reactive";
  message: string;
  timestamp: number;
  severity: "info" | "warn" | "danger" | "success";
}

interface TokenPrice {
  symbol: string;
  address: string;
  price: number;
  change?: number;
}

// ─── Addresses — UPDATE AFTER DEPLOY ─────────────────────────────────────────
const CONTRACTS = {
  oracle:   (import.meta.env.VITE_ORACLE_ADDRESS  || "0x0000000000000000000000000000000000000000") as `0x${string}`,
  lending:  (import.meta.env.VITE_LENDING_ADDRESS || "0x0000000000000000000000000000000000000000") as `0x${string}`,
  guardian: (import.meta.env.VITE_GUARDIAN_ADDRESS|| "0x0000000000000000000000000000000000000000") as `0x${string}`,
};

const HEALTH_COLOR = (hf: number) => {
  if (hf >= 200) return "#22c55e";
  if (hf >= 175) return "#84cc16";
  if (hf >= 150) return "#eab308";
  return "#ef4444";
};

const HEALTH_LABEL = (hf: number) => {
  if (hf === Infinity) return "∞";
  if (hf >= 200) return "Healthy";
  if (hf >= 175) return "At Risk";
  if (hf >= 150) return "Warning";
  return "Liquidatable";
};

// ─── App ──────────────────────────────────────────────────────────────────────

export default function App() {
  const [walletAddress, setWalletAddress] = useState<string | null>(null);
  const [positions, setPositions] = useState<Position[]>([]);
  const [prices, setPrices] = useState<TokenPrice[]>([
    { symbol: "ETH", address: TOKENS.ETH, price: 3200, change: 0 },
    { symbol: "BTC", address: TOKENS.BTC, price: 65000, change: 0 },
    { symbol: "SOL", address: TOKENS.SOL, price: 150, change: 0 },
  ]);
  const [events, setEvents] = useState<LiveEvent[]>([]);
  const [guardianStats, setGuardianStats] = useState({ liquidations: 0, fired: 0, lastBlock: 0 });
  const [isConnected, setIsConnected] = useState(false);
  const [reactivityLive, setReactivityLive] = useState(false);
  const [activeTab, setActiveTab] = useState<"dashboard" | "positions" | "oracle">("dashboard");

  // Form state
  const [newCollateral, setNewCollateral] = useState("10");
  const [newDebt, setNewDebt] = useState("20000");
  const [selectedToken, setSelectedToken] = useState(TOKENS.ETH);
  const [newPrice, setNewPrice] = useState("");
  const [priceToken, setPriceToken] = useState(TOKENS.ETH);

  const publicClient = createPublicClient({ chain: somniaTestnet, transport: http() });
  const walletClientRef = useRef<any>(null);
  const eventIdRef = useRef(0);

  const addEvent = useCallback((type: LiveEvent["type"], message: string, severity: LiveEvent["severity"]) => {
    setEvents(prev => [{
      id: String(eventIdRef.current++),
      type, message, severity,
      timestamp: Date.now(),
    }, ...prev].slice(0, 30));
  }, []);

  // ── Connect Wallet ──────────────────────────────────────────────────────────
  const connectWallet = async () => {
    if (!window.ethereum) { alert("Install MetaMask!"); return; }
    try {
      const [address] = await window.ethereum.request({ method: "eth_requestAccounts" });
      setWalletAddress(address);
      walletClientRef.current = createWalletClient({ account: address, chain: somniaTestnet, transport: custom(window.ethereum) });
      setIsConnected(true);
      addEvent("reactive", "Wallet connected to Somnia Testnet", "success");
      await refreshData();
    } catch (e: any) { addEvent("reactive", `Connection failed: ${e.message}`, "danger"); }
  };

  // ── Refresh On-Chain Data ───────────────────────────────────────────────────
  const refreshData = useCallback(async () => {
    try {
      // Fetch prices
      const updatedPrices = await Promise.all(
        prices.map(async (t) => {
          try {
            const price = await publicClient.readContract({ address: CONTRACTS.oracle, abi: ORACLE_ABI, functionName: "getPrice", args: [t.address as `0x${string}`] }) as bigint;
            const priceNum = Number(formatUnits(price, 18));
            const change = priceNum - t.price;
            return { ...t, price: priceNum, change };
          } catch { return t; }
        })
      );
      setPrices(updatedPrices);

      // Fetch active users & positions
      const users = await publicClient.readContract({ address: CONTRACTS.lending, abi: LENDING_ABI, functionName: "getActiveUsers" }) as `0x${string}`[];
      const positionData = await Promise.all(
        users.map(async (user) => {
          const pos = await publicClient.readContract({ address: CONTRACTS.lending, abi: LENDING_ABI, functionName: "positions", args: [user] }) as [bigint, bigint, string, boolean, bigint];
          const hf  = await publicClient.readContract({ address: CONTRACTS.lending, abi: LENDING_ABI, functionName: "getHealthFactor", args: [user] }) as bigint;
          return {
            user,
            collateral: pos[0],
            debt: pos[1],
            collateralToken: pos[2],
            healthFactor: Number(hf),
            active: pos[3],
          };
        })
      );
      setPositions(positionData);

      // Fetch guardian stats
      const stats = await publicClient.readContract({ address: CONTRACTS.guardian, abi: GUARDIAN_ABI, functionName: "getStats" }) as [bigint, bigint, bigint, bigint];
      setGuardianStats({ liquidations: Number(stats[0]), fired: Number(stats[1]), lastBlock: Number(stats[2]) });
    } catch (e: any) {
      // Expected if contracts not deployed yet
      console.log("Refresh:", e.message);
    }
  }, [prices, publicClient]);

  // ── Open Position ───────────────────────────────────────────────────────────
  const openPosition = async () => {
    if (!walletClientRef.current || !walletAddress) return;
    try {
      const collateralAmount = parseUnits(newCollateral, 18);
      const debtAmount = parseUnits(newDebt, 18);
      const { request } = await publicClient.simulateContract({
        address: CONTRACTS.lending, abi: LENDING_ABI,
        functionName: "openPosition",
        args: [selectedToken as `0x${string}`, collateralAmount, debtAmount],
        account: walletAddress as `0x${string}`,
      });
      const hash = await walletClientRef.current.writeContract(request);
      addEvent("price", `Position opened! TX: ${hash.slice(0, 10)}...`, "success");
      setTimeout(refreshData, 3000);
    } catch (e: any) { addEvent("risk", `Failed: ${e.message?.slice(0, 60)}`, "danger"); }
  };

  // ── Update Price (Demo) ─────────────────────────────────────────────────────
  const updatePrice = async () => {
    if (!walletClientRef.current || !walletAddress || !newPrice) return;
    try {
      const priceWei = parseUnits(newPrice, 18);
      const { request } = await publicClient.simulateContract({
        address: CONTRACTS.oracle, abi: ORACLE_ABI,
        functionName: "setPrice",
        args: [priceToken as `0x${string}`, priceWei],
        account: walletAddress as `0x${string}`,
      });
      const hash = await walletClientRef.current.writeContract(request);
      addEvent("price", `🔔 PriceUpdated emitted → Somnia Reactivity fires → Guardian scans all positions`, "info");
      setTimeout(() => {
        addEvent("reactive", `⚡ _onEvent() triggered on LiquidationGuardian`, "success");
        refreshData();
      }, 4000);
    } catch (e: any) { addEvent("risk", `Failed: ${e.message?.slice(0, 60)}`, "danger"); }
  };

  // Poll for live data
  useEffect(() => {
    refreshData();
    const interval = setInterval(refreshData, 10000);
    return () => clearInterval(interval);
  }, []);

  // ─── Render ──────────────────────────────────────────────────────────────────
  const atRiskCount = positions.filter(p => p.healthFactor < 175 && p.healthFactor >= 150).length;
  const liquidatableCount = positions.filter(p => p.healthFactor < 150).length;

  return (
    <div style={{
      minHeight: "100vh",
      background: "#050a0f",
      color: "#e2e8f0",
      fontFamily: "'IBM Plex Mono', 'Courier New', monospace",
    }}>
      {/* CSS */}
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@300;400;500;600;700&display=swap');
        * { box-sizing: border-box; margin: 0; padding: 0; }
        ::-webkit-scrollbar { width: 4px; } ::-webkit-scrollbar-track { background: #0d1117; } ::-webkit-scrollbar-thumb { background: #1e3a5f; }
        .btn { border: none; cursor: pointer; transition: all 0.15s; font-family: inherit; }
        .btn:hover { opacity: 0.85; transform: translateY(-1px); }
        .btn:active { transform: translateY(0); }
        .pulse { animation: pulse 2s infinite; }
        @keyframes pulse { 0%,100% { opacity: 1; } 50% { opacity: 0.4; } }
        .slide-in { animation: slideIn 0.3s ease; }
        @keyframes slideIn { from { transform: translateX(-10px); opacity: 0; } to { transform: translateX(0); opacity: 1; } }
        .hf-bar { transition: width 0.6s cubic-bezier(.4,0,.2,1); }
        .tab { transition: all 0.15s; }
        .tab.active { background: #0d2137; border-bottom: 2px solid #3b82f6; }
        .tab:hover:not(.active) { background: #0a1829; }
        input, select { background: #0d1a2a; border: 1px solid #1e3a5f; color: #e2e8f0; padding: 8px 12px; border-radius: 6px; font-family: inherit; font-size: 13px; width: 100%; outline: none; transition: border 0.15s; }
        input:focus, select:focus { border-color: #3b82f6; }
        .card { background: #0a1829; border: 1px solid #1e3a5f; border-radius: 12px; padding: 20px; }
        .event-item { border-left: 3px solid transparent; padding: 8px 12px; margin: 4px 0; border-radius: 0 6px 6px 0; background: #0d1a2a; font-size: 11px; }
      `}</style>

      {/* ── Header ─────────────────────────────────────────────────────────────── */}
      <header style={{ background: "#080f1a", borderBottom: "1px solid #1e3a5f", padding: "0 24px", display: "flex", alignItems: "center", justifyContent: "space-between", height: 56 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <div style={{ width: 32, height: 32, background: "linear-gradient(135deg, #1d4ed8 0%, #7c3aed 100%)", borderRadius: 8, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 16 }}>⚡</div>
          <div>
            <span style={{ fontWeight: 700, fontSize: 16, color: "#fff", letterSpacing: 1 }}>REACT</span>
            <span style={{ fontWeight: 300, fontSize: 16, color: "#60a5fa" }}>GUARD</span>
          </div>
          <div style={{ marginLeft: 8, fontSize: 10, color: "#475569", borderLeft: "1px solid #1e3a5f", paddingLeft: 12 }}>
            Reactive Liquidation Guardian · Somnia Testnet
          </div>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          {/* Reactivity status */}
          <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11, color: guardianStats.fired > 0 ? "#22c55e" : "#475569" }}>
            <div className={guardianStats.fired > 0 ? "pulse" : ""} style={{ width: 6, height: 6, borderRadius: "50%", background: guardianStats.fired > 0 ? "#22c55e" : "#374151" }} />
            {guardianStats.fired > 0 ? `Reactivity LIVE · ${guardianStats.fired} events` : "Reactivity Idle"}
          </div>

          {!isConnected ? (
            <button className="btn" onClick={connectWallet} style={{ background: "linear-gradient(135deg, #1d4ed8, #7c3aed)", color: "#fff", padding: "8px 16px", borderRadius: 8, fontSize: 12, fontFamily: "inherit", fontWeight: 600 }}>
              Connect Wallet
            </button>
          ) : (
            <div style={{ background: "#0a1829", border: "1px solid #22c55e", borderRadius: 8, padding: "6px 12px", fontSize: 11, color: "#22c55e" }}>
              ✓ {walletAddress?.slice(0, 6)}...{walletAddress?.slice(-4)}
            </div>
          )}
        </div>
      </header>

      {/* ── Tabs ───────────────────────────────────────────────────────────────── */}
      <div style={{ background: "#080f1a", borderBottom: "1px solid #1e3a5f", display: "flex", padding: "0 24px" }}>
        {(["dashboard", "positions", "oracle"] as const).map(tab => (
          <button key={tab} className={`tab btn ${activeTab === tab ? "active" : ""}`} onClick={() => setActiveTab(tab)}
            style={{ padding: "10px 20px", fontSize: 11, color: activeTab === tab ? "#60a5fa" : "#64748b", background: "transparent", textTransform: "uppercase", letterSpacing: 1, fontFamily: "inherit", fontWeight: 600, border: "none" }}>
            {tab}
          </button>
        ))}
      </div>

      <main style={{ padding: "24px", maxWidth: 1400, margin: "0 auto" }}>
        {activeTab === "dashboard" && (
          <div>
            {/* Stat Cards */}
            <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 16, marginBottom: 24 }}>
              {[
                { label: "Active Positions", value: positions.length, color: "#60a5fa", icon: "📊" },
                { label: "At Risk", value: atRiskCount, color: "#eab308", icon: "⚠️" },
                { label: "Liquidatable", value: liquidatableCount, color: "#ef4444", icon: "🚨" },
                { label: "Auto-Liquidations", value: guardianStats.liquidations, color: "#22c55e", icon: "⚡" },
              ].map(s => (
                <div key={s.label} className="card" style={{ textAlign: "center" }}>
                  <div style={{ fontSize: 24, marginBottom: 4 }}>{s.icon}</div>
                  <div style={{ fontSize: 28, fontWeight: 700, color: s.color }}>{s.value}</div>
                  <div style={{ fontSize: 11, color: "#64748b", marginTop: 4 }}>{s.label}</div>
                </div>
              ))}
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 340px", gap: 20 }}>
              {/* Position Health Monitor */}
              <div className="card">
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 20 }}>
                  <h2 style={{ fontSize: 13, fontWeight: 600, color: "#94a3b8", textTransform: "uppercase", letterSpacing: 1 }}>Position Health Monitor</h2>
                  <span style={{ fontSize: 10, color: "#475569" }}>AUTO-UPDATES ON PRICE CHANGE</span>
                </div>

                {positions.length === 0 ? (
                  <div style={{ textAlign: "center", color: "#475569", padding: "48px 0", fontSize: 13 }}>
                    No active positions · Open one in the Positions tab
                  </div>
                ) : (
                  positions.map(pos => {
                    const hfDisplay = pos.healthFactor > 1e10 ? "∞" : `${pos.healthFactor}%`;
                    const barPct = Math.min((pos.healthFactor / 300) * 100, 100);
                    const color = HEALTH_COLOR(pos.healthFactor);
                    const label = HEALTH_LABEL(pos.healthFactor);
                    const tokenSymbol = TOKEN_NAMES[pos.collateralToken.toLowerCase()] || "???";
                    return (
                      <div key={pos.user} style={{ marginBottom: 16, padding: "16px", background: "#0d1a2a", borderRadius: 8, border: `1px solid ${color}30` }}>
                        <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 10 }}>
                          <div style={{ fontSize: 11 }}>
                            <span style={{ color: "#64748b" }}>User: </span>
                            <span style={{ color: "#93c5fd" }}>{pos.user.slice(0, 8)}...{pos.user.slice(-6)}</span>
                          </div>
                          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                            <span style={{ fontSize: 10, color: "#64748b" }}>{tokenSymbol} collateral</span>
                            <span style={{ fontSize: 12, fontWeight: 700, padding: "2px 8px", borderRadius: 4, background: `${color}20`, color }}>{label}</span>
                          </div>
                        </div>
                        <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 8, fontSize: 11, color: "#64748b" }}>
                          <span>Collateral: {Number(formatUnits(pos.collateral, 18)).toFixed(2)} {tokenSymbol}</span>
                          <span>Debt: ${Number(formatUnits(pos.debt, 18)).toFixed(0)}</span>
                          <span style={{ color, fontWeight: 700, fontSize: 14 }}>HF: {hfDisplay}</span>
                        </div>
                        {/* Health bar */}
                        <div style={{ height: 6, background: "#1e293b", borderRadius: 3, overflow: "hidden" }}>
                          <div className="hf-bar" style={{ height: "100%", width: `${barPct}%`, background: `linear-gradient(90deg, ${color}88, ${color})`, borderRadius: 3 }} />
                        </div>
                        {pos.healthFactor < 175 && (
                          <div style={{ marginTop: 8, fontSize: 10, color: "#ef4444" }}>
                            {pos.healthFactor < 150 ? "⚡ Queued for auto-liquidation by ReactGuard" : "⚠️ Below alert threshold — Guardian watching"}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>

              {/* Live Event Feed */}
              <div className="card" style={{ padding: 0, overflow: "hidden" }}>
                <div style={{ padding: "16px 20px", borderBottom: "1px solid #1e3a5f", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <h2 style={{ fontSize: 12, fontWeight: 600, color: "#94a3b8", textTransform: "uppercase", letterSpacing: 1 }}>Live Event Feed</h2>
                  <div className="pulse" style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 10, color: "#22c55e" }}>
                    <div style={{ width: 5, height: 5, borderRadius: "50%", background: "#22c55e" }} />
                    LIVE
                  </div>
                </div>
                <div style={{ padding: 12, maxHeight: 480, overflowY: "auto" }}>
                  {events.length === 0 ? (
                    <div style={{ color: "#475569", fontSize: 11, textAlign: "center", padding: 24 }}>
                      Waiting for on-chain events...
                    </div>
                  ) : (
                    events.map(evt => {
                      const borderColor = { info: "#3b82f6", warn: "#eab308", danger: "#ef4444", success: "#22c55e" }[evt.severity];
                      return (
                        <div key={evt.id} className="event-item slide-in" style={{ borderLeftColor: borderColor }}>
                          <div style={{ color: "#94a3b8" }}>{evt.message}</div>
                          <div style={{ color: "#475569", marginTop: 2, fontSize: 10 }}>
                            {new Date(evt.timestamp).toLocaleTimeString()}
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            </div>

            {/* Token Prices */}
            <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 16, marginTop: 20 }}>
              {prices.map(t => (
                <div key={t.symbol} className="card" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <div>
                    <div style={{ fontSize: 16, fontWeight: 700, color: "#fff" }}>{t.symbol}</div>
                    <div style={{ fontSize: 11, color: "#64748b", marginTop: 2 }}>{t.address.slice(0, 10)}...</div>
                  </div>
                  <div style={{ textAlign: "right" }}>
                    <div style={{ fontSize: 20, fontWeight: 700, color: "#60a5fa" }}>${t.price.toLocaleString()}</div>
                    {t.change !== undefined && t.change !== 0 && (
                      <div style={{ fontSize: 11, color: t.change > 0 ? "#22c55e" : "#ef4444" }}>
                        {t.change > 0 ? "+" : ""}{t.change.toFixed(0)}
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {activeTab === "positions" && (
          <div style={{ maxWidth: 600 }}>
            <div className="card">
              <h2 style={{ fontSize: 13, color: "#94a3b8", textTransform: "uppercase", letterSpacing: 1, marginBottom: 20 }}>Open Position</h2>
              <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                <div>
                  <label style={{ fontSize: 11, color: "#64748b", display: "block", marginBottom: 6 }}>Collateral Token</label>
                  <select value={selectedToken} onChange={e => setSelectedToken(e.target.value)}>
                    <option value={TOKENS.ETH}>ETH ($3200)</option>
                    <option value={TOKENS.BTC}>BTC ($65000)</option>
                    <option value={TOKENS.SOL}>SOL ($150)</option>
                  </select>
                </div>
                <div>
                  <label style={{ fontSize: 11, color: "#64748b", display: "block", marginBottom: 6 }}>Collateral Amount (tokens)</label>
                  <input value={newCollateral} onChange={e => setNewCollateral(e.target.value)} placeholder="10" />
                </div>
                <div>
                  <label style={{ fontSize: 11, color: "#64748b", display: "block", marginBottom: 6 }}>Debt Amount (USD, scaled 1e18)</label>
                  <input value={newDebt} onChange={e => setNewDebt(e.target.value)} placeholder="20000" />
                </div>
                <div style={{ background: "#0d1a2a", borderRadius: 8, padding: 12, fontSize: 11, color: "#64748b" }}>
                  💡 Position is monitored by the ReactGuard. If price drops and health falls below 150%, the Guardian's <code style={{ color: "#60a5fa" }}>_onEvent()</code> liquidates it atomically — no backend needed.
                </div>
                <button className="btn" onClick={openPosition} style={{ background: "linear-gradient(135deg, #1d4ed8, #7c3aed)", color: "#fff", padding: "12px", borderRadius: 8, fontSize: 13, fontFamily: "inherit", fontWeight: 600 }}>
                  Open Position
                </button>
              </div>
            </div>
          </div>
        )}

        {activeTab === "oracle" && (
          <div style={{ maxWidth: 600 }}>
            <div className="card">
              <h2 style={{ fontSize: 13, color: "#94a3b8", textTransform: "uppercase", letterSpacing: 1, marginBottom: 8 }}>Update Price — Demo Trigger</h2>
              <p style={{ fontSize: 11, color: "#475569", marginBottom: 20, lineHeight: 1.6 }}>
                Updating a token price emits a <code style={{ color: "#60a5fa" }}>PriceUpdated</code> event.
                The Somnia Reactivity Precompile detects this and atomically calls <code style={{ color: "#22c55e" }}>_onEvent()</code> on the LiquidationGuardian
                — which scans all positions and liquidates any that are underwater. Zero backend.
              </p>
              <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                <div>
                  <label style={{ fontSize: 11, color: "#64748b", display: "block", marginBottom: 6 }}>Token</label>
                  <select value={priceToken} onChange={e => setPriceToken(e.target.value)}>
                    <option value={TOKENS.ETH}>ETH</option>
                    <option value={TOKENS.BTC}>BTC</option>
                    <option value={TOKENS.SOL}>SOL</option>
                  </select>
                </div>
                <div>
                  <label style={{ fontSize: 11, color: "#64748b", display: "block", marginBottom: 6 }}>New Price (USD)</label>
                  <input value={newPrice} onChange={e => setNewPrice(e.target.value)} placeholder="e.g. 2800 to crash ETH and trigger liquidations" />
                </div>
                <div style={{ background: "#1a0f0f", border: "1px solid #7f1d1d", borderRadius: 8, padding: 12, fontSize: 11, color: "#fca5a5" }}>
                  ⚡ Reactivity Flow: setPrice() → PriceUpdated event → Precompile detects → _onEvent() called → Guardian liquidates
                </div>
                <button className="btn" onClick={updatePrice} style={{ background: "#7f1d1d", color: "#fff", padding: "12px", borderRadius: 8, fontSize: 13, fontFamily: "inherit", fontWeight: 600 }}>
                  Trigger Price Update
                </button>
              </div>
            </div>

            {/* Reactivity Architecture Diagram */}
            <div className="card" style={{ marginTop: 16 }}>
              <h3 style={{ fontSize: 12, color: "#64748b", marginBottom: 16, textTransform: "uppercase", letterSpacing: 1 }}>How It Works</h3>
              <div style={{ fontSize: 11, lineHeight: 2 }}>
                {[
                  ["1", "MockPriceOracle.setPrice()", "#60a5fa", "Emits PriceUpdated event"],
                  ["2", "Somnia Reactivity Precompile (0x0100)", "#7c3aed", "Detects event in same block"],
                  ["3", "LiquidationGuardian._onEvent()", "#22c55e", "Scans all positions atomically"],
                  ["4", "MockLendingProtocol.liquidate()", "#eab308", "Liquidates unhealthy positions"],
                ].map(([step, contract, color, desc]) => (
                  <div key={step} style={{ display: "flex", gap: 12, alignItems: "center", padding: "6px 0", borderBottom: "1px solid #0d1a2a" }}>
                    <div style={{ width: 20, height: 20, borderRadius: "50%", background: color as string, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 10, color: "#000", fontWeight: 700, flexShrink: 0 }}>{step}</div>
                    <div>
                      <div style={{ color: color as string, fontWeight: 600 }}>{contract}</div>
                      <div style={{ color: "#475569", fontSize: 10 }}>{desc}</div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
