package app.piano.tablet;

import android.content.Context;
import android.content.pm.PackageManager;
import android.media.midi.MidiDevice;
import android.media.midi.MidiDeviceInfo;
import android.media.midi.MidiInputPort;
import android.media.midi.MidiManager;
import android.media.midi.MidiOutputPort;
import android.media.midi.MidiReceiver;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Consumer;

/** Пианино по USB через системный MIDI Android. В WebView нет Web MIDI, поэтому байты передаём странице сами. */
@SuppressWarnings("deprecation") // новые методы есть только с Android 13, а старые работают везде
final class PianoMidi extends MidiManager.DeviceCallback {
    private static final class Dev {
        MidiDevice device; String name;
        final List<MidiOutputPort> from = new ArrayList<>();
        final Map<String, MidiInputPort> to = new ConcurrentHashMap<>();
        final List<String> ins = new ArrayList<>();
    }
    private final MidiManager man;
    private final Consumer<String> js;
    private final boolean allowVirtual;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final Map<Integer, Dev> devs = new ConcurrentHashMap<>();
    private boolean started, closed;

    PianoMidi(Context c, Consumer<String> js, boolean allowVirtual) {
        this.js = js; this.allowVirtual = allowVirtual;
        man = c.getPackageManager().hasSystemFeature(PackageManager.FEATURE_MIDI) ? (MidiManager) c.getSystemService(Context.MIDI_SERVICE) : null;
    }

    /** Страница готова слушать. Повторный вызов (страница перезагрузилась) просто отдаёт список ещё раз. */
    void start() {
        if (man == null) { js.accept("window.__midi&&__midi.state(null)"); return; }
        if (!started) {
            started = true;
            man.registerDeviceCallback(this, ui);
            for (MidiDeviceInfo i : man.getDevices()) onDeviceAdded(i);
        }
        publish();
    }
    void close() {
        closed = true;
        if (man != null && started) man.unregisterDeviceCallback(this);
        for (Dev d : devs.values()) shut(d);
        devs.clear();
    }

    @Override public void onDeviceAdded(MidiDeviceInfo info) {
        // Виртуальные «устройства» других программ не открываем; в отладочной сборке через них идёт проверка.
        if (closed || devs.containsKey(info.getId()) || (info.getType() == MidiDeviceInfo.TYPE_VIRTUAL && !allowVirtual)) return;
        Dev d = new Dev();
        devs.put(info.getId(), d);
        man.openDevice(info, dev -> {
            if (dev == null) { devs.remove(info.getId()); return; }
            if (closed || devs.get(info.getId()) != d) { quiet(dev); return; } // кабель уже выдернули
            d.device = dev; d.name = name(info);
            for (MidiDeviceInfo.PortInfo p : info.getPorts()) {
                String id = d.name + "#" + p.getPortNumber();
                if (p.getType() == MidiDeviceInfo.PortInfo.TYPE_OUTPUT) {
                    MidiOutputPort o = dev.openOutputPort(p.getPortNumber());
                    if (o == null) continue;
                    d.from.add(o); d.ins.add(id); o.connect(new Listener(id));
                } else {
                    MidiInputPort i = dev.openInputPort(p.getPortNumber());
                    if (i != null) d.to.put(id, i);
                }
            }
            publish();
        }, ui);
    }
    @Override public void onDeviceRemoved(MidiDeviceInfo info) {
        Dev d = devs.remove(info.getId());
        if (d != null) { shut(d); publish(); }
    }
    private static void shut(Dev d) {
        for (MidiOutputPort p : d.from) quiet(p);
        for (MidiInputPort p : d.to.values()) quiet(p);
        if (d.device != null) quiet(d.device);
    }
    private static void quiet(java.io.Closeable c) { try { c.close(); } catch (IOException e) { /* уже отключено */ } }
    private static String name(MidiDeviceInfo i) {
        Bundle b = i.getProperties();
        String n = b.getString(MidiDeviceInfo.PROPERTY_PRODUCT);
        if (n == null || n.trim().isEmpty()) n = b.getString(MidiDeviceInfo.PROPERTY_NAME);
        return n == null || n.trim().isEmpty() ? "Пианино" : n.trim();
    }

    private void publish() {
        JSONArray all = new JSONArray();
        try {
            for (Dev d : devs.values()) {
                if (d.device == null) continue;
                for (String id : d.ins) all.put(new JSONObject().put("id", id).put("name", d.name).put("dir", "in"));
                for (String id : d.to.keySet()) all.put(new JSONObject().put("id", id).put("name", d.name).put("dir", "out"));
            }
        } catch (JSONException e) { return; }
        js.accept("window.__midi&&__midi.state(" + all + ")");
    }

    private final class Listener extends MidiReceiver {
        private final String id;
        Listener(String id) { this.id = JSONObject.quote(id); }
        @Override public void onSend(byte[] msg, int off, int n, long at) {
            StringBuilder s = new StringBuilder(n * 4);
            boolean useful = false;
            for (int i = 0; i < n; i++) {
                int b = msg[off + i] & 0xff;
                if (b < 0xf8) useful = true;
                if (i > 0) s.append(','); s.append(b);
            }
            if (!useful) return; // Yamaha шлёт Active Sensing каждые 0,2 с, страницу этим не будим
            ui.post(() -> {
                double age = at > 0 ? (System.nanoTime() - at) / 1e6 : 0;
                js.accept("window.__midi&&__midi.data(" + id + "," + (age > 0 && age < 1000 ? age : 0) + ",[" + s + "])");
            });
        }
    }

    void send(String id, String hex, double delayMs) {
        byte[] b = new byte[hex.length() / 2];
        for (int i = 0; i < b.length; i++) b[i] = (byte) Integer.parseInt(hex.substring(i * 2, i * 2 + 2), 16);
        for (Dev d : devs.values()) {
            MidiInputPort p = d.to.get(id);
            if (p != null) try { p.send(b, 0, b.length, System.nanoTime() + (long) (Math.max(0, delayMs) * 1e6)); return; } catch (IOException e) { return; }
        }
    }
    void flush(String id) {
        for (Dev d : devs.values()) {
            MidiInputPort p = d.to.get(id);
            if (p != null) try { p.flush(); return; } catch (IOException e) { return; }
        }
    }
}
