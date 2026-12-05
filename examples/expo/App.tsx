import { useEffect, useMemo, useState } from "react";
import { FlatList, Image, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { StatusBar } from "expo-status-bar";
import { formatUsd, type Candle, type Price, type TokenSummary } from "@maxxing/wallet-sdk/data";
import { data, pollPrices, setupProblem } from "./src/maxxing";

type Chain = { id: string; name: string | null };
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

export default function App() {
  const [chains, setChains] = useState<Chain[]>([]);
  const [chain, setChain] = useState("");
  const [tokens, setTokens] = useState<TokenSummary[] | null>(null);
  const [prices, setPrices] = useState<Record<string, Price>>({});
  const [picked, setPicked] = useState<TokenSummary | null>(null);
  const [error, setError] = useState(setupProblem ?? "");

  // The networks the MAXXING Data API covers.
  useEffect(() => {
    if (setupProblem) return;
    data.chains().then(answer => setChains(answer.items), e => setError(errorText(e)));
  }, []);

  // Trending tokens, on every network or one.
  useEffect(() => {
    if (setupProblem) return;
    let current = true;
    setTokens(null);
    data.tokens({ sort: "trending", origin: "all", chain: chain || undefined, limit: 20 })
      .then(answer => { if (current) { setTokens(answer.items); setPicked(answer.items[0] ?? null); } }, e => current && setError(errorText(e)));
    return () => { current = false; };
  }, [chain]);

  // Live prices for the listed tokens.
  const ids = useMemo(() => (tokens ?? []).map(t => t.id), [tokens]);
  useEffect(() => {
    if (!ids.length) return;
    return data.watchPrices(ids, list => setPrices(Object.fromEntries(list.map(p => [p.id, p]))), { polling: pollPrices, onError: e => setError(errorText(e)) });
  }, [ids]);

  return (
    <View style={styles.screen}>
      <StatusBar style="light" />
      <Text style={styles.title}>Markets</Text>
      {error ? <Text style={styles.error}>{error}</Text> : null}
      <View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
          {[{ id: "", name: "All" }, ...chains].map(c => (
            <Pressable key={c.id || "all"} onPress={() => setChain(c.id)} style={[styles.chip, chain === c.id && styles.chipOn]}>
              <Text style={styles.chipText}>{c.name ?? c.id}</Text>
            </Pressable>
          ))}
        </ScrollView>
      </View>
      {picked ? <Detail token={picked} price={prices[picked.id]} /> : null}
      <FlatList
        data={tokens ?? []}
        keyExtractor={t => t.id}
        ListEmptyComponent={<Text style={styles.muted}>{tokens ? "No tokens here yet." : setupProblem ? "" : "Loading…"}</Text>}
        renderItem={({ item }) => {
          const price = prices[item.id];
          const change = Number(price?.change24hPct ?? item.change24hPct ?? 0);
          return (
            <Pressable onPress={() => setPicked(item)} style={[styles.row, picked?.id === item.id && styles.rowOn]}>
              {item.imageUrl ? <Image source={{ uri: item.imageUrl }} style={styles.logo} /> : <View style={styles.logo} />}
              <View style={styles.grow}>
                <Text style={styles.symbol}>{item.symbol}</Text>
                <Text style={styles.muted} numberOfLines={1}>{item.name}</Text>
              </View>
              <View style={styles.right}>
                <Text style={styles.price}>{formatUsd(price?.priceUsd ?? item.priceUsd)}</Text>
                <Text style={change >= 0 ? styles.up : styles.down}>{change >= 0 ? "+" : ""}{change.toFixed(2)}%</Text>
              </View>
            </Pressable>
          );
        }}
      />
    </View>
  );
}

/** The picked token's last day in hourly candles, drawn as bars. */
function Detail({ token, price }: { token: TokenSummary; price: Price | undefined }) {
  const [candles, setCandles] = useState<Candle[] | null>(null);
  useEffect(() => {
    let current = true;
    setCandles(null);
    data.candles(token.id, { interval: "1h", limit: 24 }).then(answer => current && setCandles(answer.items), () => current && setCandles([]));
    return () => { current = false; };
  }, [token.id]);
  const closes = (candles ?? []).map(c => Number(c.close)).filter(Number.isFinite);
  const low = Math.min(...closes), high = Math.max(...closes);
  return (
    <View style={styles.card}>
      <Text style={styles.symbol}>{token.name} · {formatUsd(price?.priceUsd ?? token.priceUsd)}</Text>
      <View style={styles.chart}>
        {closes.map((close, i) => (
          <View key={i} style={[styles.bar, { height: `${high > low ? 15 + ((close - low) / (high - low)) * 85 : 50}%` }]} />
        ))}
      </View>
      <Text style={styles.muted}>{!candles ? "Loading chart…" : closes.length ? `24h low ${formatUsd(low)} · high ${formatUsd(high)}` : "No chart yet."}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "#0b0b10", paddingHorizontal: 16 },
  title: { color: "#f4f4f8", fontSize: 28, fontWeight: "700", marginTop: 56, marginBottom: 8 },
  error: { color: "#f43f5e", marginBottom: 8 },
  chips: { gap: 8, paddingVertical: 8 },
  chip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999, backgroundColor: "#14141c", borderWidth: 1, borderColor: "#26263a" },
  chipOn: { backgroundColor: "#8b5cf6", borderColor: "#8b5cf6" },
  chipText: { color: "#f4f4f8", fontWeight: "600" },
  card: { backgroundColor: "#14141c", borderColor: "#26263a", borderWidth: 1, borderRadius: 16, padding: 14, marginVertical: 8, gap: 8 },
  chart: { height: 90, flexDirection: "row", alignItems: "flex-end", gap: 2 },
  bar: { flex: 1, backgroundColor: "#8b5cf6", borderRadius: 2 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 10, paddingHorizontal: 8, borderRadius: 12 },
  rowOn: { backgroundColor: "#1c1730" },
  logo: { width: 36, height: 36, borderRadius: 18, backgroundColor: "#23233a" },
  grow: { flex: 1 },
  right: { alignItems: "flex-end" },
  symbol: { color: "#f4f4f8", fontWeight: "700", fontSize: 15 },
  price: { color: "#f4f4f8", fontVariant: ["tabular-nums"] },
  muted: { color: "#9a9ab0", fontSize: 13 },
  up: { color: "#22c55e" },
  down: { color: "#f43f5e" },
});
