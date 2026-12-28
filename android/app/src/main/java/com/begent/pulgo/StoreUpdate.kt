package com.begent.pulgo

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.net.Uri
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import org.json.JSONObject
import kotlin.concurrent.thread

/**
 * Begent Store 업데이트 확인 (store 의 docs/UPDATE_API.md 규격).
 * 앱이 시작할 때 스토어에 올라간 안드로이드 최신 버전과 내 versionName 을 비교해,
 * 더 높은 버전이 있으면 알리고 "업데이트" 를 누르면 시스템 브라우저로 스토어 앱 페이지를 연다.
 * 네트워크 오류·404 등 실패는 조용히 무시한다.
 */
object StoreUpdate {
    private const val STORE = "https://store.begentgroup.com"
    private const val SLUG = "app-3193cc" // 풀고

    fun check(activity: Activity) {
        val current = try {
            activity.packageManager.getPackageInfo(activity.packageName, 0).versionName
        } catch (_: Exception) { null } ?: return
        thread(name = "store-update") {
            try {
                val url = URL("$STORE/api/v1/apps/$SLUG/version?platform=android&current=" + URLEncoder.encode(current, "UTF-8"))
                val conn = (url.openConnection() as HttpURLConnection).apply { connectTimeout = 5000; readTimeout = 5000 }
                if (conn.responseCode != 200) return@thread
                val json = JSONObject(conn.inputStream.bufferedReader().use { it.readText() })
                if (!json.optBoolean("update_available")) return@thread
                val latest = json.optJSONObject("latest") ?: return@thread
                val version = latest.optString("version")
                val pageUrl = latest.optString("page_url").ifBlank { json.optString("page_url") }.ifBlank { "$STORE/app/$SLUG" }
                val notes = latest.optString("notes").trim()
                activity.runOnUiThread {
                    if (activity.isFinishing || activity.isDestroyed) return@runOnUiThread
                    AlertDialog.Builder(activity)
                        .setTitle("새 버전이 있어요")
                        .setMessage(buildString {
                            append("풀고 $version 이 나왔어요 (지금 $current).\n스토어에서 새 버전을 받을까요?")
                            if (notes.isNotEmpty()) append("\n\n바뀐 점\n").append(notes)
                        })
                        .setPositiveButton("확인") { _, _ ->
                            try {
                                activity.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(pageUrl)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                            } catch (_: Exception) { /* 브라우저 없음 */ }
                        }
                        .setNegativeButton("나중에", null)
                        .show()
                }
            } catch (_: Exception) { /* 무시 */ }
        }
    }
}
