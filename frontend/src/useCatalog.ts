import { mergeInstallerReceipts, type Receipt } from "./installer";
import { useEffect, useRef, useState } from "react";
import type { ManageableItem } from "./data/items";
import { applyReleaseCheck, mergeInventory, type Installation, type CategoryAssignment, type ReleaseCheck } from "./inventory";

export async function readApiJson(response: Response) {
  let data;
  try { data = await response.json(); }
  catch { throw new Error(`DotCode API returned an invalid response (HTTP ${response.status}). Restart the DotCode server, then reload.`); }
  if (!response.ok) throw new Error(data?.error || `DotCode API request failed (HTTP ${response.status}).`);
  return data;
}

type UnmanagedInventory = {
  items: { kind: string; name: string; path: string; agent?: string; ports?: number[] }[];
  warnings: string[];
};

export function useCatalog() {
  const [items, setItems] = useState<ManageableItem[]>([]);
  const [receipts, setReceipts] = useState<Receipt[]>([]);
  const [unmanaged, setUnmanaged] = useState<UnmanagedInventory | { error: string } | null>(null);
  const [catalogLoaded, setCatalogLoaded] = useState(false);
  const [inventoryLoaded, setInventoryLoaded] = useState(false);
  const [inventoryError, setInventoryError] = useState("");
  const releaseChecks = useRef(new Map<string, ReleaseCheck>());

  const checkUpdates = async (item: ManageableItem) => {
    let check: ReleaseCheck;
    try {
      const response = await fetch(`/api/updates?githubUrl=${encodeURIComponent(item.githubUrl)}`);
      const data = await readApiJson(response);
      check = data;
    } catch (error) {
      check = { githubUrl: item.githubUrl, checkedAt: new Date().toISOString(), error: error instanceof Error ? error.message : 'Update check failed.' };
    }
    releaseChecks.current.set(item.githubUrl, check);
    setItems(previous => previous.map(entry => entry.githubUrl === item.githubUrl ? applyReleaseCheck(entry, check) : entry));
  };

  const refreshUnmanaged = () => fetch("/api/installer/unmanaged").then(readApiJson).then(setUnmanaged, error => {
    setUnmanaged({ error: error instanceof Error ? error.message : "Scan unavailable." });
  });

  const refreshInventory = async () => {
    const scan = refreshUnmanaged();
    try {
      const [data, installer] = await Promise.all([
        fetch("/api/inventory").then(readApiJson),
        fetch("/api/installer").then(readApiJson),
      ]);
      setReceipts(installer.receipts);
      setItems(previous => mergeInstallerReceipts(mergeInventory(previous, data.installations as Installation[], data.categories as CategoryAssignment[] | undefined, [...releaseChecks.current.values()]), installer.receipts as Receipt[]));
      setInventoryLoaded(true);
      setInventoryError("");
    } catch (error) {
      setInventoryError(error instanceof Error ? error.message : "Inventory unavailable.");
    }
    await scan;
  };

  const refreshCatalog = async () => {
    try {
      const response = await fetch("/api/catalog");
      const data = await readApiJson(response);
      let catalog = data.items as ManageableItem[] | null;
      if (!catalog) {
        let legacy: ManageableItem[] | null = null;
        try { legacy = JSON.parse(localStorage.getItem("dotcode_items") || "null"); } catch {}
        const imported = await readApiJson(await fetch("/api/catalog", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ items: legacy ?? [] }) }));
        catalog = imported.items as ManageableItem[];
      }
      setItems(mergeInventory(catalog, []));
      setCatalogLoaded(true);
      await refreshInventory();
    } catch (error) {
      setInventoryError(error instanceof Error ? error.message : "Catalog unavailable.");
    }
  };

  const removeCard = async (id: string) => {
    const response = await fetch('/api/catalog/cards', { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id }) });
    if (response.status !== 204) {
      await readApiJson(response);
      throw new Error('DotCode did not confirm removal.');
    }
    setItems(previous => previous.filter(item => item.id !== id));
    void refreshInventory();
  };

  useEffect(() => { void refreshCatalog(); }, []);

  return { items, receipts, unmanaged, inventoryError, inventoryLoaded, catalogLoaded, refreshCatalog, refreshInventory, refreshUnmanaged, checkUpdates, removeCard };
}
