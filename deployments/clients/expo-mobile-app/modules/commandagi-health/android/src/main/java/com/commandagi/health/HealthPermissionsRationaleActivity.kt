package com.commandagi.health

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Bundle

/**
 * Health Connect opens this from its permission screen's privacy-policy link. Keep the destination
 * identical to the Play Console privacy-policy URL; the browser remains the canonical rendered copy.
 */
class HealthPermissionsRationaleActivity : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://commandagi.com/privacy")))
    finish()
  }
}
