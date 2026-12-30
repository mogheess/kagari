package com.manhwa.engine.web

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.webkit.CookieManager
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import android.window.OnBackInvokedCallback
import android.window.OnBackInvokedDispatcher

/**
 * A minimal in-app browser used to clear Cloudflare challenges manually.
 *
 * It shares the process-wide [CookieManager] with the engine's OkHttp cookie jar
 * ([eu.kanade.tachiyomi.network.AndroidCookieJar]), so once the user solves the
 * challenge the resulting `cf_clearance` cookie is immediately usable by the
 * source's HTTP client. The WebView UA is forced to match the network client's
 * UA (passed via intent) so the cleared cookie stays valid for OkHttp requests.
 */
class SourceWebViewActivity : Activity() {

    private var webView: WebView? = null

    /** The page this was opened for, so the clearance check looks at the right host. */
    private var pageUrl: String? = null

    /** `cf_clearance` for [pageUrl] when the activity opened; null when there was none. */
    private var clearanceAtOpen: String? = null

    /** Registered only while there are earlier pages; see [updateBackCallback]. */
    private var backCallback: OnBackInvokedCallback? = null

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val url = intent.getStringExtra(EXTRA_URL)
        if (url.isNullOrBlank()) {
            finish()
            return
        }
        val ua = intent.getStringExtra(EXTRA_UA)
        pageUrl = url
        clearanceAtOpen = clearanceFor(url)
        // Report "nothing changed" unless closing finds a new clearance, so a
        // caller never acts on a result it didn't get.
        setResult(RESULT_OK, Intent().putExtra(RESULT_CLEARED, false))

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(BG)
        }

        val bar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setBackgroundColor(BAR)
            setPadding(dp(14), dp(10), dp(8), dp(10))
        }
        val title = TextView(this).apply {
            text = hostOf(url)
            setTextColor(Color.WHITE)
            textSize = 15f
            maxLines = 1
            layoutParams = LinearLayout.LayoutParams(0, WRAP, 1f)
        }
        val reload = barButton("Reload") { webView?.reload() }
        val done = barButton("Done") { finish() }
        bar.addView(title)
        bar.addView(reload)
        bar.addView(done)

        val progress = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
            max = 100
            layoutParams = LinearLayout.LayoutParams(MATCH, dp(3))
            visibility = View.GONE
        }

        val view = WebView(this).apply {
            layoutParams = LinearLayout.LayoutParams(MATCH, 0, 1f)
        }
        webView = view
        configure(view, ua)
        view.webChromeClient = object : WebChromeClient() {
            override fun onProgressChanged(v: WebView, newProgress: Int) {
                progress.progress = newProgress
                progress.visibility = if (newProgress in 1..99) View.VISIBLE else View.GONE
            }
        }
        // Default client keeps navigation (including the Cloudflare challenge
        // redirect chain) inside this WebView.
        view.webViewClient = object : WebViewClient() {
            override fun doUpdateVisitedHistory(v: WebView, url: String?, isReload: Boolean) {
                super.doUpdateVisitedHistory(v, url, isReload)
                updateBackCallback()
            }
        }

        root.addView(bar)
        root.addView(progress)
        root.addView(view)
        setContentView(root)
        fitSystemBars(root, bar, view)

        view.loadUrl(url)
    }

    /**
     * Android 15 draws every app edge to edge, which put the toolbar under the
     * status bar, where its buttons can't be tapped. The toolbar's background
     * runs up behind the status bar and its contents move below it; the page
     * stops above the navigation bar and the keyboard. Older versions already
     * lay the window out between the bars, so they need none of this.
     */
    private fun fitSystemBars(root: View, bar: View, page: View) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.VANILLA_ICE_CREAM) return
        // Light icons: both bars sit over this screen's dark colours, whatever
        // the phone's theme.
        val lightBars = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or
            WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
        window.insetsController?.setSystemBarsAppearance(0, lightBars)

        val left = bar.paddingLeft
        val top = bar.paddingTop
        val right = bar.paddingRight
        val bottom = bar.paddingBottom
        root.setOnApplyWindowInsetsListener { _, insets ->
            val safe = insets.getInsets(
                WindowInsets.Type.systemBars() or
                    WindowInsets.Type.displayCutout() or
                    WindowInsets.Type.ime(),
            )
            bar.setPadding(left + safe.left, top + safe.top, right + safe.right, bottom)
            page.layoutParams = (page.layoutParams as LinearLayout.LayoutParams).apply {
                setMargins(safe.left, 0, safe.right, safe.bottom)
            }
            // Consumed, so the WebView doesn't make room for the same bars again.
            WindowInsets.CONSUMED
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun configure(view: WebView, ua: String?) {
        CookieManager.getInstance().apply {
            setAcceptCookie(true)
            setAcceptThirdPartyCookies(view, true)
        }
        view.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            useWideViewPort = true
            loadWithOverviewMode = true
            if (!ua.isNullOrBlank()) userAgentString = ua
        }
    }

    private fun barButton(label: String, onClick: () -> Unit): TextView = TextView(this).apply {
        text = label
        setTextColor(ACCENT)
        textSize = 14f
        setTypeface(typeface, android.graphics.Typeface.BOLD)
        setPadding(dp(12), dp(8), dp(12), dp(8))
        isClickable = true
        setOnClickListener { onClick() }
    }

    /**
     * Tells the caller whether the user came back with a new Cloudflare
     * clearance for the page's host — a cookie that wasn't there, or changed,
     * since the activity opened. The app retries only then: a retry without a
     * new cookie would fail exactly as before and flash the error again.
     */
    private fun reportClearance() {
        val url = pageUrl ?: return
        val now = clearanceFor(url)
        val cleared = now != null && now != clearanceAtOpen
        setResult(RESULT_OK, Intent().putExtra(RESULT_CLEARED, cleared))
    }

    override fun finish() {
        // Covers every way out (Done, back, the system closing the task).
        CookieManager.getInstance().flush()
        reportClearance()
        super.finish()
    }

    private fun goBackOrClose() {
        val view = webView
        if (view != null && view.canGoBack()) view.goBack() else finish()
    }

    /** Android 15 and older; from 16 on, back only reaches [backCallback]. */
    @Deprecated("Deprecated in Java")
    override fun onBackPressed() = goBackOrClose()

    /**
     * Android 16 stopped calling [onBackPressed] for apps that target it, and
     * its default is to close the activity. So this takes back over, but only
     * while there are earlier pages: on the first one, the system closes the
     * screen itself (through [finish]) and previews the screen behind.
     *
     * It goes by the page list, not `canGoBack()`: that skips pages a script
     * added until the user touches the page, and nothing reports the change.
     * [goBackOrClose] asks it when back is pressed.
     */
    private fun updateBackCallback() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.BAKLAVA) return
        val hasEarlierPages = (webView?.copyBackForwardList()?.currentIndex ?: 0) > 0
        val registered = backCallback
        if (hasEarlierPages && registered == null) {
            val callback = OnBackInvokedCallback { goBackOrClose() }
            onBackInvokedDispatcher.registerOnBackInvokedCallback(
                OnBackInvokedDispatcher.PRIORITY_DEFAULT,
                callback,
            )
            backCallback = callback
        } else if (!hasEarlierPages && registered != null) {
            onBackInvokedDispatcher.unregisterOnBackInvokedCallback(registered)
            backCallback = null
        }
    }

    override fun onDestroy() {
        webView?.run {
            stopLoading()
            destroy()
        }
        webView = null
        CookieManager.getInstance().flush()
        super.onDestroy()
    }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

    companion object {
        const val EXTRA_URL = "url"
        const val EXTRA_UA = "ua"

        /** Boolean result extra: a new `cf_clearance` appeared while open. */
        const val RESULT_CLEARED = "cleared"

        /** The `cf_clearance` value CookieManager would send to [url], if any. */
        fun clearanceFor(url: String): String? =
            CookieManager.getInstance().getCookie(url)
                ?.split(';')
                ?.map { it.trim() }
                ?.firstOrNull { it.startsWith("cf_clearance=") }
                ?.substringAfter('=')
                ?.takeIf { it.isNotEmpty() }

        private const val BG = 0xFF0E0E11.toInt()
        private const val BAR = 0xFF17171C.toInt()
        private const val ACCENT = 0xFF2FD3B6.toInt()
        private const val MATCH = ViewGroup.LayoutParams.MATCH_PARENT
        private const val WRAP = ViewGroup.LayoutParams.WRAP_CONTENT

        private fun hostOf(url: String): String = try {
            Uri.parse(url).host ?: url
        } catch (_: Throwable) {
            url
        }
    }
}
