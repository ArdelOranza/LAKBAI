package com.lakbai.app;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.speech.RecognizerIntent;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.content.ContextCompat;
import com.getcapacitor.BridgeActivity;
import java.util.ArrayList;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {
  private ActivityResultLauncher<Intent> speechLauncher;
  private ActivityResultLauncher<String> audioPermLauncher;
  private String pendingLang = "en-PH";

  @Override
  protected void onCreate(Bundle savedInstanceState) {
    super.onCreate(savedInstanceState);

    speechLauncher = registerForActivityResult(
      new ActivityResultContracts.StartActivityForResult(),
      result -> {
        if (result.getResultCode() == Activity.RESULT_OK && result.getData() != null) {
          ArrayList<String> matches = result.getData().getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS);
          String transcript = (matches != null && !matches.isEmpty()) ? matches.get(0) : "";
          dispatchJs("window.__lakbaiVoiceResult && window.__lakbaiVoiceResult(" + JSONObject.quote(transcript) + ");");
        } else {
          dispatchJs("window.__lakbaiVoiceError && window.__lakbaiVoiceError('cancelled');");
        }
      }
    );

    audioPermLauncher = registerForActivityResult(
      new ActivityResultContracts.RequestPermission(),
      granted -> {
        if (Boolean.TRUE.equals(granted)) {
          launchSpeechPrompt(pendingLang);
        } else {
          dispatchJs("window.__lakbaiVoiceError && window.__lakbaiVoiceError('Microphone permission denied');");
        }
      }
    );

    WebView webView = getBridge() != null ? getBridge().getWebView() : null;
    if (webView != null) {
      webView.addJavascriptInterface(new LakbAISpeechBridge(), "LakbAISpeech");
      webView.addJavascriptInterface(new LakbAIShareBridge(), "LakbAIShare");
    }
  }

  private void launchSpeechPrompt(String lang) {
    Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
    intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
    intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, (lang != null && !lang.isEmpty()) ? lang : "en-PH");
    intent.putExtra(RecognizerIntent.EXTRA_PROMPT, "Speak now…");
    try {
      speechLauncher.launch(intent);
    } catch (Exception e) {
      dispatchJs("window.__lakbaiVoiceError && window.__lakbaiVoiceError('Voice recognition unavailable on this device');");
    }
  }

  private void dispatchJs(String script) {
    runOnUiThread(() -> {
      WebView webView = getBridge() != null ? getBridge().getWebView() : null;
      if (webView != null) {
        webView.evaluateJavascript(script, null);
      }
    });
  }

  private class LakbAISpeechBridge {
    @JavascriptInterface
    public void start(String lang) {
      pendingLang = (lang != null && !lang.isEmpty()) ? lang : "en-PH";
      runOnUiThread(() -> {
        if (ContextCompat.checkSelfPermission(MainActivity.this, Manifest.permission.RECORD_AUDIO)
            == PackageManager.PERMISSION_GRANTED) {
          launchSpeechPrompt(pendingLang);
        } else {
          audioPermLauncher.launch(Manifest.permission.RECORD_AUDIO);
        }
      });
    }
  }

  private class LakbAIShareBridge {
    @JavascriptInterface
    public boolean share(String title, String text, String url) {
      final String safeTitle = (title != null && !title.trim().isEmpty()) ? title.trim() : "LakbAI";
      final StringBuilder body = new StringBuilder();
      if (text != null && !text.trim().isEmpty()) body.append(text.trim());
      if (url != null && !url.trim().isEmpty()) {
        if (body.length() > 0) body.append("\n");
        body.append(url.trim());
      }
      final String shareBody = body.length() > 0 ? body.toString() : safeTitle;
      runOnUiThread(() -> {
        try {
          Intent send = new Intent(Intent.ACTION_SEND);
          send.setType("text/plain");
          send.putExtra(Intent.EXTRA_SUBJECT, safeTitle);
          send.putExtra(Intent.EXTRA_TEXT, shareBody);
          startActivity(Intent.createChooser(send, "Share via"));
        } catch (Exception ignored) {
          // JS caller falls back to clipboard if native chooser is unavailable.
        }
      });
      return true;
    }
  }
}
