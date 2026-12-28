package com.begent.pulgo

import android.content.Intent
import android.os.Bundle
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import org.json.JSONArray
import org.json.JSONObject
import java.util.Locale

/**
 * 읽어 주기(TTS)와 음성 인식(STT). Android WebView 에는 브라우저 음성 기능(Web Speech API)이 없어서
 * 앱이 대신 해 주고, 결과는 window.pulgoNativeEvent(type, id, payload) 로 웹에 알린다.
 */
class Voice(private val act: MainActivity) {
    private var tts: TextToSpeech? = null
    private var ttsReady = false
    private val queue = mutableListOf<() -> Unit>() // TTS 준비 전에 온 요청
    private var engine: String? = null // null = 기기 기본 엔진
    private val triedFor = mutableMapOf<String, MutableSet<String>>() // 언어별로 이미 써 본 엔진

    private var rec: SpeechRecognizer? = null
    private var recId: String? = null

    private fun emit(type: String, id: String, payload: String? = null) {
        act.runOnUiThread { act.jsEvent(type, id, payload) }
    }

    // ---------- TTS ----------
    private fun ensureTts(then: () -> Unit) {
        if (ttsReady) { then(); return }
        queue += then
        if (tts != null) return
        var created: TextToSpeech? = null
        val listener = TextToSpeech.OnInitListener { status ->
            val t = created ?: return@OnInitListener
            if (t !== tts) return@OnInitListener // 엔진을 바꾸느라 버린 인스턴스
            ttsReady = status == TextToSpeech.SUCCESS
            t.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                override fun onStart(utteranceId: String) {}
                override fun onDone(utteranceId: String) = emit("tts-done", utteranceId)
                @Deprecated("old api")
                override fun onError(utteranceId: String) = emit("tts-done", utteranceId)
                override fun onStop(utteranceId: String, interrupted: Boolean) = emit("tts-done", utteranceId)
            })
            val pending = queue.toList()
            queue.clear()
            pending.forEach { it() }
            // 시작하지 못했으면 다음 요청 때 다시 만들어 본다
            if (!ttsReady && tts === t) { t.shutdown(); tts = null }
        }
        created = if (engine != null) TextToSpeech(act, listener, engine) else TextToSpeech(act, listener)
        tts = created
    }

    fun speak(text: String, lang: String, rate: Double, pitch: Double, id: String) {
        act.runOnUiThread { ensureTts { speakNow(text, lang, rate, pitch, id) } }
    }

    private fun speakNow(text: String, lang: String, rate: Double, pitch: Double, id: String) {
        val t = tts
        if (!ttsReady || t == null) { emit("tts-error", id, "이 기기의 읽어 주기(TTS)를 시작할 수 없어요. 설정 > 글자 읽어주기를 확인해 주세요."); return }
        val loc = Locale.forLanguageTag(lang)
        if (t.isLanguageAvailable(loc) < TextToSpeech.LANG_AVAILABLE) {
            // 지금 엔진(예: 삼성 TTS)에 이 언어 음성이 없으면 기기에 있는 다른 엔진(예: Google TTS)으로 바꿔 본다
            val tried = triedFor.getOrPut(lang) { mutableSetOf() }
            tried += (engine ?: t.defaultEngine ?: "")
            val next = runCatching { t.engines.map { it.name } }.getOrDefault(emptyList()).firstOrNull { it !in tried }
            if (next != null) {
                tried += next
                switchEngine(next) { speakNow(text, lang, rate, pitch, id) }
                return
            }
            val name = loc.getDisplayLanguage(Locale.KOREAN)
            emit("tts-error", id, "이 기기에 $name 읽어 주기 음성이 없어요. 설정 > 일반 > 글자 읽어주기(TTS)에서 $name 음성 데이터를 받거나 Google 음성 엔진을 골라 주세요.")
            return
        }
        t.language = loc
        t.setSpeechRate(rate.toFloat().coerceIn(0.4f, 2f))
        t.setPitch(pitch.toFloat().coerceIn(0.5f, 2f))
        t.speak(text, TextToSpeech.QUEUE_ADD, Bundle(), id)
    }

    private fun switchEngine(name: String, then: () -> Unit) {
        tts?.shutdown()
        tts = null
        ttsReady = false
        engine = name
        ensureTts(then)
    }

    fun stopSpeak() {
        act.runOnUiThread { tts?.stop() }
    }

    // ---------- STT ----------
    fun listen(lang: String, id: String) {
        act.runOnUiThread {
            if (!SpeechRecognizer.isRecognitionAvailable(act)) {
                emit("stt-error", id, "이 기기에서는 음성 인식을 쓸 수 없어요 (Google 음성 인식이 필요해요)")
                return@runOnUiThread
            }
            act.withMicPermission { granted ->
                if (!granted) { emit("stt-error", id, "마이크를 쓸 수 있게 허용해 주세요"); return@withMicPermission }
                start(lang, id)
            }
        }
    }

    private fun start(lang: String, id: String) {
        recId?.let { emit("stt-error", it, "취소됨") }
        rec?.destroy()
        recId = id
        val r = SpeechRecognizer.createSpeechRecognizer(act)
        rec = r
        r.setRecognitionListener(object : RecognitionListener {
            override fun onReadyForSpeech(params: Bundle?) {}
            override fun onBeginningOfSpeech() {}
            override fun onRmsChanged(rmsdB: Float) {}
            override fun onBufferReceived(buffer: ByteArray?) {}
            override fun onEndOfSpeech() {}
            override fun onEvent(eventType: Int, params: Bundle?) {}
            override fun onPartialResults(partial: Bundle) {
                val list = partial.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION) ?: return
                list.firstOrNull()?.takeIf { it.isNotBlank() }?.let { emit("stt-partial", id, it) }
            }
            override fun onResults(results: Bundle) {
                val list = results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION) ?: arrayListOf()
                val o = JSONObject().put("text", list.firstOrNull() ?: "").put("alts", JSONArray(list))
                finish(id) { emit("stt-result", id, o.toString()) }
            }
            override fun onError(error: Int) {
                val msg = when (error) {
                    SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> "소리를 알아듣지 못했어요. 조금 더 크게, 또박또박 읽어 볼까요?"
                    SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "마이크를 쓸 수 있게 허용해 주세요"
                    SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT -> "인터넷 연결을 확인해 주세요"
                    SpeechRecognizer.ERROR_RECOGNIZER_BUSY -> "음성 인식이 바빠요. 잠시 뒤 다시 해 보세요"
                    else -> "음성 인식 오류 ($error)"
                }
                finish(id) { emit("stt-error", id, msg) }
            }
        })
        val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE, lang)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, lang)
            .putExtra(RecognizerIntent.EXTRA_ONLY_RETURN_LANGUAGE_PREFERENCE, true)
            .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
            .putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 5)
            .putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 1500L)
        r.startListening(intent)
    }

    private fun finish(id: String, then: () -> Unit) {
        if (recId != id) return
        recId = null
        then()
        act.runOnUiThread { rec?.destroy(); rec = null }
    }

    fun stopListen() {
        act.runOnUiThread { rec?.stopListening() }
    }

    fun destroy() {
        tts?.shutdown(); tts = null
        rec?.destroy(); rec = null
    }
}
