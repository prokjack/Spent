"use client";

import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { Check, RefreshCw } from "lucide-react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { listOpenAICompatibleModels } from "@/lib/api";

interface LocalServerConfigProps {
  url: string;
  setUrl: (v: string) => void;
  model: string;
  setModel: (v: string) => void;
  apiKey: string;
  setApiKey: (v: string) => void;
  /** A key is already stored on the server; blank input keeps it. */
  hasStoredKey?: boolean;
}

/** Debounces the URL so typing doesn't fire a request per keystroke. */
function useDebounced<T>(value: T, ms: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return debounced;
}

export function LocalServerConfig({
  url,
  setUrl,
  model,
  setModel,
  apiKey,
  setApiKey,
  hasStoredKey = false,
}: LocalServerConfigProps) {
  const t = useTranslations("settings.ai");
  const debouncedUrl = useDebounced(url, 400);
  const debouncedKey = useDebounced(apiKey, 400);
  const { data, isFetching, isError, refetch } = useQuery({
    queryKey: ["openai-compatible-models", debouncedUrl, debouncedKey],
    queryFn: () => listOpenAICompatibleModels(debouncedUrl, debouncedKey),
    retry: false,
    staleTime: 10_000,
  });

  const models = data?.models ?? [];
  const needsKey = data?.needsKey === true;
  const reachable = !isError && data !== undefined && !data.error;

  // Pick the only served model automatically; Strata serves exactly one.
  const firstModel = data?.models?.[0];
  useEffect(() => {
    if (!model && firstModel) setModel(firstModel);
  }, [model, firstModel, setModel]);

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Label htmlFor="openai-url">{t("localServerUrlLabel")}</Label>
        <Input
          id="openai-url"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="http://localhost:8080/v1"
          className="font-mono"
        />
        <p className="text-xs text-muted-foreground">{t("localServerUrlHint")}</p>
      </div>

      <div className="space-y-2">
        <Label htmlFor="openai-key">{t("localServerKeyLabel")}</Label>
        <Input
          id="openai-key"
          type="password"
          autoComplete="off"
          value={apiKey}
          onChange={(e) => setApiKey(e.target.value)}
          placeholder={hasStoredKey ? "••••••••" : t("localServerKeyPlaceholder")}
          className="font-mono"
        />
        <p className="text-xs text-muted-foreground">
          {hasStoredKey ? t("localServerKeyStoredHint") : t("localServerKeyHint")}
        </p>
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <Label>{t("modelLabel")}</Label>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => refetch()}
            disabled={isFetching}
            className="h-7 gap-1.5 text-xs text-muted-foreground"
          >
            <RefreshCw className={`size-3.5 ${isFetching ? "animate-spin" : ""}`} />
            {t("refreshModels")}
          </Button>
        </div>
        {reachable && models.length > 0 ? (
          <Select value={model} onValueChange={(v) => v && setModel(v)}>
            <SelectTrigger className="w-full">
              <SelectValue placeholder={t("pickModelPlaceholder")} />
            </SelectTrigger>
            <SelectContent>
              {(models.includes(model) || !model ? models : [model, ...models]).map(
                (m) => (
                  <SelectItem key={m} value={m}>
                    <span className="font-mono text-[13px]">{m}</span>
                  </SelectItem>
                )
              )}
            </SelectContent>
          </Select>
        ) : (
          <Input
            value={model}
            onChange={(e) => setModel(e.target.value)}
            placeholder="qwen4-35b-a3b"
            className="font-mono"
          />
        )}
      </div>

      {reachable && models.includes(model) ? (
        <div className="flex items-center gap-2 rounded-md border border-primary/30 bg-primary/5 px-3 py-2 text-sm">
          <Check className="size-4 text-primary" strokeWidth={2.5} />
          <span>
            {t.rich("localServerReady", {
              model,
              b: (chunks) => <span className="font-medium">{chunks}</span>,
            })}
          </span>
        </div>
      ) : reachable ? (
        <div className="rounded-md border border-dashed bg-muted/20 px-3 py-2 text-xs text-muted-foreground">
          {models.length === 0 ? t("localServerNoModels") : t("localServerModelMissing")}
        </div>
      ) : !isFetching ? (
        <div className="rounded-md border border-dashed bg-muted/20 px-3 py-2 text-xs text-destructive">
          {needsKey ? t("localServerNeedsKey") : t("localServerUnreachable")}
        </div>
      ) : null}
    </div>
  );
}
