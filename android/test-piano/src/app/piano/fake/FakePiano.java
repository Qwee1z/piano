package app.piano.fake;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.media.midi.MidiDeviceService;
import android.media.midi.MidiReceiver;
import android.os.Build;
import android.util.Log;

import java.io.IOException;

/** Шлёт байты из команды adb: am broadcast -a app.piano.PLAY --es hex 904050. Полученное от приложения пишет в журнал. */
public final class FakePiano extends MidiDeviceService {
    private final BroadcastReceiver cmd = new BroadcastReceiver() {
        @Override public void onReceive(Context c, Intent i) {
            String h = i.getStringExtra("hex");
            byte[] b = new byte[h.length() / 2];
            for (int k = 0; k < b.length; k++) b[k] = (byte) Integer.parseInt(h.substring(k * 2, k * 2 + 2), 16);
            try { getOutputPortReceivers()[0].send(b, 0, b.length); } catch (IOException e) { Log.e("FakePiano", "send", e); }
        }
    };
    @Override public void onCreate() {
        super.onCreate();
        IntentFilter f = new IntentFilter("app.piano.PLAY");
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(cmd, f, Context.RECEIVER_EXPORTED); else registerReceiver(cmd, f);
    }
    @Override public void onDestroy() { unregisterReceiver(cmd); super.onDestroy(); }
    @Override public MidiReceiver[] onGetInputPortReceivers() {
        return new MidiReceiver[]{new MidiReceiver() {
            @Override public void onSend(byte[] m, int off, int n, long at) {
                StringBuilder s = new StringBuilder();
                for (int i = 0; i < n; i++) s.append(String.format("%02x", m[off + i]));
                Log.i("FakePiano", "got " + s + " in " + (at - System.nanoTime()) / 1000000 + " ms");
            }
        }};
    }
}
