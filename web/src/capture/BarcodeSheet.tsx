import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { tr } from "../i18n";
import { IconX } from "../icons";

type Phase = "starting" | "scanning" | "denied" | "nocam" | "failed";

const EAN = /^\d{8,14}$/;

/** Full-screen camera sheet: scans EAN/UPC with @zxing, plus manual entry for when the camera can't. */
export function BarcodeSheet({ onClose, onEan }: { onClose: () => void; onEan: (ean: string) => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [phase, setPhase] = useState<Phase>("starting");
  const [manual, setManual] = useState("");
  const done = useRef(false);

  useEffect(() => {
    let stop: (() => void) | null = null;
    let cancelled = false;
    const video = videoRef.current;
    if (!video || !navigator.mediaDevices?.getUserMedia) {
      setPhase("nocam");
      return;
    }
    (async () => {
      try {
        const [{ BrowserMultiFormatReader, BarcodeFormat }, { DecodeHintType }] = await Promise.all([
          import("@zxing/browser"),
          import("@zxing/library"),
        ]);
        const hints = new Map<number, unknown>([
          [
            DecodeHintType.POSSIBLE_FORMATS,
            [BarcodeFormat.EAN_13, BarcodeFormat.EAN_8, BarcodeFormat.UPC_A, BarcodeFormat.UPC_E],
          ],
        ]);
        const reader = new BrowserMultiFormatReader(hints as never, { delayBetweenScanAttempts: 120 });
        const controls = await reader.decodeFromConstraints(
          { audio: false, video: { facingMode: { ideal: "environment" } } },
          video,
          (result, _err, c) => {
            if (!result || done.current) return;
            done.current = true;
            c.stop();
            onEan(result.getText());
          },
        );
        if (cancelled) {
          controls.stop();
          return;
        }
        stop = () => controls.stop();
        setPhase("scanning");
      } catch (e) {
        if (cancelled) return;
        const name = (e as { name?: string })?.name;
        setPhase(
          name === "NotAllowedError" || name === "SecurityError"
            ? "denied"
            : name === "NotFoundError" || name === "OverconstrainedError" || name === "NotReadableError"
              ? "nocam"
              : "failed",
        );
      }
    })();
    return () => {
      cancelled = true;
      stop?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const manualOk = EAN.test(manual.trim());
  const submitManual = () => {
    if (!manualOk || done.current) return;
    done.current = true;
    onEan(manual.trim());
  };

  const problem =
    phase === "denied"
      ? tr({
          de: "Ich darf die Kamera gerade nicht benutzen. Das ist kein Problem: Du kannst die Nummer unter dem Strichcode unten eintippen. Oder erlaube die Kamera in den Einstellungen deines Geräts und versuch es nochmal.",
          en: "I'm not allowed to use the camera right now. No problem: type the number under the barcode below. Or allow the camera in your device settings and try again.",
          tr: "Şu an kamerayı kullanamıyorum. Sorun değil: barkodun altındaki numarayı aşağıya yazabilirsin. Ya da cihaz ayarlarından kameraya izin verip tekrar dene.",
        })
      : phase === "nocam"
        ? tr({
            de: "Auf diesem Gerät finde ich keine Kamera. Tipp einfach die Nummer unter dem Strichcode unten ein.",
            en: "I can't find a camera on this device. Just type the number under the barcode below.",
            tr: "Bu cihazda kamera bulamıyorum. Barkodun altındaki numarayı aşağıya yazman yeterli.",
          })
        : phase === "failed"
          ? tr({
              de: "Die Kamera lässt sich nicht starten. Tipp die Nummer unter dem Strichcode unten ein.",
              en: "The camera won't start. Type the number under the barcode below.",
              tr: "Kamera başlatılamadı. Barkodun altındaki numarayı aşağıya yaz.",
            })
          : null;

  return createPortal(
    <div className="bc-sheet" role="dialog" aria-modal="true" aria-label={tr({ de: "Barcode scannen", en: "Scan barcode", tr: "Barkod tara" })}>
      <div className="bc-top">
        <span className="bc-title">{tr({ de: "Barcode scannen", en: "Scan barcode", tr: "Barkod tara" })}</span>
        <button
          className="bc-x"
          aria-label={tr({ de: "Schließen", en: "Close", tr: "Kapat" })}
          onClick={onClose}
        >
          <IconX width={20} height={20} />
        </button>
      </div>
      <div className="bc-view">
        <video ref={videoRef} className="bc-video" playsInline muted autoPlay />
        {phase === "starting" || phase === "scanning" ? (
          <>
            <div className="bc-reticle" aria-hidden="true">
              <span className="bc-line" />
            </div>
            <p className="bc-hint">
              {phase === "starting"
                ? tr({ de: "Kamera startet …", en: "Starting camera …", tr: "Kamera açılıyor …" })
                : tr({
                    de: "Halte den Strichcode in den Rahmen.",
                    en: "Hold the barcode inside the frame.",
                    tr: "Barkodu çerçevenin içine tut.",
                  })}
            </p>
          </>
        ) : (
          <p className="bc-problem">{problem}</p>
        )}
      </div>
      <form
        className="bc-manual"
        onSubmit={(e) => {
          e.preventDefault();
          submitManual();
        }}
      >
        <label className="bc-label" htmlFor="bc-ean">
          {tr({ de: "Oder Nummer eintippen", en: "Or type the number", tr: "Ya da numarayı yaz" })}
        </label>
        <div className="bc-row">
          <input
            id="bc-ean"
            className="bc-input"
            inputMode="numeric"
            autoComplete="off"
            pattern="[0-9]*"
            maxLength={14}
            placeholder="4006381333931"
            value={manual}
            onChange={(e) => setManual(e.target.value.replace(/\D/g, ""))}
          />
          <button className="btn btn-primary bc-go" type="submit" disabled={!manualOk}>
            {tr({ de: "Suchen", en: "Look up", tr: "Ara" })}
          </button>
        </div>
      </form>
    </div>,
    document.body,
  );
}
