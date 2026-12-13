package com.commandagi.edge

import android.Manifest
import android.content.ContentProviderOperation
import android.content.ContentUris
import android.content.ContentValues
import android.content.Context
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.CalendarContract
import android.provider.ContactsContract
import androidx.core.content.ContextCompat
import java.util.TimeZone

internal object ContactsProvider {
  fun permitted(context: Context): Boolean =
    ContextCompat.checkSelfPermission(context, Manifest.permission.READ_CONTACTS) ==
      PackageManager.PERMISSION_GRANTED &&
      ContextCompat.checkSelfPermission(context, Manifest.permission.WRITE_CONTACTS) ==
      PackageManager.PERMISSION_GRANTED

  fun search(context: Context, query: String, limit: Int): List<Map<String, Any>> {
    val results = mutableListOf<Map<String, Any>>()
    val selection = if (query.isBlank()) null else "${ContactsContract.Contacts.DISPLAY_NAME_PRIMARY} LIKE ?"
    val args = if (query.isBlank()) null else arrayOf("%${query.take(256)}%")
    context.contentResolver.query(
      ContactsContract.Contacts.CONTENT_URI,
      arrayOf(ContactsContract.Contacts._ID),
      selection,
      args,
      "${ContactsContract.Contacts.DISPLAY_NAME_PRIMARY} COLLATE NOCASE ASC",
    )?.use { cursor ->
      val idColumn = cursor.getColumnIndexOrThrow(ContactsContract.Contacts._ID)
      while (cursor.moveToNext() && results.size < limit.coerceIn(1, 100)) {
        contact(context, cursor.getLong(idColumn))?.let(results::add)
      }
    }
    return results
  }

  fun contactFromUri(context: Context, uri: Uri): Map<String, Any>? {
    context.contentResolver.query(
      uri,
      arrayOf(ContactsContract.Contacts._ID),
      null,
      null,
      null,
    )?.use { cursor ->
      if (cursor.moveToFirst()) {
        return contact(
          context,
          cursor.getLong(cursor.getColumnIndexOrThrow(ContactsContract.Contacts._ID)),
        )
      }
    }
    return null
  }

  fun upsert(context: Context, input: Map<String, Any?>): Map<String, Any> {
    val requestedContactId = input["id"]?.toString()?.toLongOrNull()
    val existingRawId = requestedContactId?.let { firstRawContactId(context, it) }
    if (requestedContactId != null && existingRawId == null) {
      throw IllegalArgumentException("contact_not_found")
    }
    val operations = arrayListOf<ContentProviderOperation>()
    val rawBackReference: Int?
    val rawId: Long?
    if (existingRawId == null) {
      rawBackReference = operations.size
      rawId = null
      operations += ContentProviderOperation.newInsert(ContactsContract.RawContacts.CONTENT_URI)
        .withValue(ContactsContract.RawContacts.ACCOUNT_TYPE, null)
        .withValue(ContactsContract.RawContacts.ACCOUNT_NAME, null)
        .build()
    } else {
      rawBackReference = null
      rawId = existingRawId
      operations += ContentProviderOperation.newDelete(ContactsContract.Data.CONTENT_URI)
        .withSelection(
          "${ContactsContract.Data.RAW_CONTACT_ID}=? AND ${ContactsContract.Data.MIMETYPE} IN (?,?,?,?,?)",
          arrayOf(
            existingRawId.toString(),
            ContactsContract.CommonDataKinds.StructuredName.CONTENT_ITEM_TYPE,
            ContactsContract.CommonDataKinds.Phone.CONTENT_ITEM_TYPE,
            ContactsContract.CommonDataKinds.Email.CONTENT_ITEM_TYPE,
            ContactsContract.CommonDataKinds.Organization.CONTENT_ITEM_TYPE,
            ContactsContract.CommonDataKinds.Nickname.CONTENT_ITEM_TYPE,
          ),
        )
        .build()
    }
    fun dataInsert(mime: String): ContentProviderOperation.Builder {
      val builder = ContentProviderOperation.newInsert(ContactsContract.Data.CONTENT_URI)
        .withValue(ContactsContract.Data.MIMETYPE, mime)
      return if (rawId != null) {
        builder.withValue(ContactsContract.Data.RAW_CONTACT_ID, rawId)
      } else {
        builder.withValueBackReference(
          ContactsContract.Data.RAW_CONTACT_ID,
          requireNotNull(rawBackReference),
        )
      }
    }

    val nickname = bounded(input["nickname"])
    if (nickname.isNotEmpty()) {
      operations += dataInsert(ContactsContract.CommonDataKinds.Nickname.CONTENT_ITEM_TYPE)
        .withValue(ContactsContract.CommonDataKinds.Nickname.NAME, nickname)
        .build()
    }

    val given = bounded(input["givenName"])
    val family = bounded(input["familyName"])
    val middle = bounded(input["middleName"])
    if (given.isNotEmpty() || family.isNotEmpty() || middle.isNotEmpty()) {
      operations += dataInsert(ContactsContract.CommonDataKinds.StructuredName.CONTENT_ITEM_TYPE)
        .withValue(ContactsContract.CommonDataKinds.StructuredName.GIVEN_NAME, given)
        .withValue(ContactsContract.CommonDataKinds.StructuredName.FAMILY_NAME, family)
        .withValue(ContactsContract.CommonDataKinds.StructuredName.MIDDLE_NAME, middle)
        .build()
    }
    labeled(input["phoneNumbers"]).forEach { item ->
      operations += dataInsert(ContactsContract.CommonDataKinds.Phone.CONTENT_ITEM_TYPE)
        .withValue(ContactsContract.CommonDataKinds.Phone.NUMBER, item.second)
        .withValue(ContactsContract.CommonDataKinds.Phone.TYPE, ContactsContract.CommonDataKinds.Phone.TYPE_CUSTOM)
        .withValue(ContactsContract.CommonDataKinds.Phone.LABEL, item.first)
        .build()
    }
    labeled(input["emailAddresses"]).forEach { item ->
      operations += dataInsert(ContactsContract.CommonDataKinds.Email.CONTENT_ITEM_TYPE)
        .withValue(ContactsContract.CommonDataKinds.Email.ADDRESS, item.second)
        .withValue(ContactsContract.CommonDataKinds.Email.TYPE, ContactsContract.CommonDataKinds.Email.TYPE_CUSTOM)
        .withValue(ContactsContract.CommonDataKinds.Email.LABEL, item.first)
        .build()
    }
    val organization = bounded(input["organizationName"])
    val title = bounded(input["jobTitle"])
    if (organization.isNotEmpty() || title.isNotEmpty()) {
      operations += dataInsert(ContactsContract.CommonDataKinds.Organization.CONTENT_ITEM_TYPE)
        .withValue(ContactsContract.CommonDataKinds.Organization.COMPANY, organization)
        .withValue(ContactsContract.CommonDataKinds.Organization.TITLE, title)
        .build()
    }
    val results = context.contentResolver.applyBatch(ContactsContract.AUTHORITY, operations)
    val contactId = requestedContactId ?: run {
      val insertedRawId = results.firstOrNull()?.uri?.lastPathSegment?.toLongOrNull()
        ?: throw IllegalStateException("contact_insert_failed")
      contactIdForRaw(context, insertedRawId)
        ?: throw IllegalStateException("contact_insert_not_visible")
    }
    return contact(context, contactId) ?: throw IllegalStateException("contact_readback_failed")
  }

  private fun contact(context: Context, contactId: Long): Map<String, Any>? {
    var displayName = ""
    context.contentResolver.query(
      ContactsContract.Contacts.CONTENT_URI,
      arrayOf(ContactsContract.Contacts.DISPLAY_NAME_PRIMARY),
      "${ContactsContract.Contacts._ID}=?",
      arrayOf(contactId.toString()),
      null,
    )?.use { cursor ->
      if (!cursor.moveToFirst()) return null
      displayName = bounded(cursor.getString(0))
    } ?: return null

    var given = ""
    var family = ""
    var middle = ""
    var organization = ""
    var jobTitle = ""
    var nickname = ""
    context.contentResolver.query(
      ContactsContract.Data.CONTENT_URI,
      arrayOf(
        ContactsContract.Data.MIMETYPE,
        ContactsContract.Data.DATA1,
        ContactsContract.Data.DATA2,
        ContactsContract.Data.DATA3,
        ContactsContract.Data.DATA4,
        ContactsContract.Data.DATA5,
      ),
      "${ContactsContract.Data.CONTACT_ID}=? AND ${ContactsContract.Data.MIMETYPE} IN (?,?,?)",
      arrayOf(
        contactId.toString(),
        ContactsContract.CommonDataKinds.StructuredName.CONTENT_ITEM_TYPE,
        ContactsContract.CommonDataKinds.Organization.CONTENT_ITEM_TYPE,
        ContactsContract.CommonDataKinds.Nickname.CONTENT_ITEM_TYPE,
      ),
      null,
    )?.use { cursor ->
      while (cursor.moveToNext()) {
        when (cursor.getString(0)) {
          ContactsContract.CommonDataKinds.StructuredName.CONTENT_ITEM_TYPE -> {
            given = bounded(cursor.getString(2))
            family = bounded(cursor.getString(3))
            middle = bounded(cursor.getString(5))
          }
          ContactsContract.CommonDataKinds.Organization.CONTENT_ITEM_TYPE -> {
            organization = bounded(cursor.getString(1))
            jobTitle = bounded(cursor.getString(4))
          }
          ContactsContract.CommonDataKinds.Nickname.CONTENT_ITEM_TYPE -> {
            nickname = bounded(cursor.getString(1))
          }
        }
      }
    }
    val body = linkedMapOf<String, Any>(
      "id" to contactId.toString(),
      "phoneNumbers" to values(
        context,
        ContactsContract.CommonDataKinds.Phone.CONTENT_URI,
        ContactsContract.CommonDataKinds.Phone.CONTACT_ID,
        ContactsContract.CommonDataKinds.Phone.LABEL,
        ContactsContract.CommonDataKinds.Phone.NUMBER,
        contactId,
      ),
      "emailAddresses" to values(
        context,
        ContactsContract.CommonDataKinds.Email.CONTENT_URI,
        ContactsContract.CommonDataKinds.Email.CONTACT_ID,
        ContactsContract.CommonDataKinds.Email.LABEL,
        ContactsContract.CommonDataKinds.Email.ADDRESS,
        contactId,
      ),
    )
    put(body, "displayName", displayName)
    put(body, "givenName", given)
    put(body, "familyName", family)
    put(body, "middleName", middle)
    put(body, "nickname", nickname)
    put(body, "organizationName", organization)
    put(body, "jobTitle", jobTitle)
    return body
  }

  private fun values(
    context: Context,
    uri: Uri,
    contactColumn: String,
    labelColumn: String,
    valueColumn: String,
    contactId: Long,
  ): List<Map<String, String>> {
    val values = mutableListOf<Map<String, String>>()
    context.contentResolver.query(
      uri,
      arrayOf(labelColumn, valueColumn),
      "$contactColumn=?",
      arrayOf(contactId.toString()),
      null,
    )?.use { cursor ->
      while (cursor.moveToNext() && values.size < 20) {
        val value = bounded(cursor.getString(1))
        if (value.isNotEmpty()) {
          val item = linkedMapOf("value" to value)
          bounded(cursor.getString(0)).takeIf(String::isNotEmpty)?.let { item["label"] = it }
          values += item
        }
      }
    }
    return values
  }

  private fun firstRawContactId(context: Context, contactId: Long): Long? {
    context.contentResolver.query(
      ContactsContract.RawContacts.CONTENT_URI,
      arrayOf(ContactsContract.RawContacts._ID),
      "${ContactsContract.RawContacts.CONTACT_ID}=? AND ${ContactsContract.RawContacts.DELETED}=0",
      arrayOf(contactId.toString()),
      ContactsContract.RawContacts._ID,
    )?.use { if (it.moveToFirst()) return it.getLong(0) }
    return null
  }

  private fun contactIdForRaw(context: Context, rawId: Long): Long? {
    context.contentResolver.query(
      ContactsContract.RawContacts.CONTENT_URI,
      arrayOf(ContactsContract.RawContacts.CONTACT_ID),
      "${ContactsContract.RawContacts._ID}=?",
      arrayOf(rawId.toString()),
      null,
    )?.use { if (it.moveToFirst()) return it.getLong(0) }
    return null
  }
}

internal object CalendarProvider {
  fun permitted(context: Context): Boolean =
    ContextCompat.checkSelfPermission(context, Manifest.permission.READ_CALENDAR) ==
      PackageManager.PERMISSION_GRANTED &&
      ContextCompat.checkSelfPermission(context, Manifest.permission.WRITE_CALENDAR) ==
      PackageManager.PERMISSION_GRANTED

  fun query(context: Context, fromMs: Long, toMs: Long, limit: Int): Map<String, Any> {
    val builder = CalendarContract.Instances.CONTENT_URI.buildUpon()
    ContentUris.appendId(builder, fromMs)
    ContentUris.appendId(builder, toMs)
    val events = mutableListOf<Map<String, Any>>()
    context.contentResolver.query(
      builder.build(),
      arrayOf(
        CalendarContract.Instances.EVENT_ID,
        CalendarContract.Instances.CALENDAR_ID,
        CalendarContract.Instances.BEGIN,
        CalendarContract.Instances.END,
        CalendarContract.Instances.TITLE,
        CalendarContract.Instances.DESCRIPTION,
        CalendarContract.Instances.EVENT_LOCATION,
        CalendarContract.Instances.ALL_DAY,
      ),
      null,
      null,
      "${CalendarContract.Instances.BEGIN} ASC",
    )?.use { cursor ->
      while (cursor.moveToNext() && events.size < limit.coerceIn(1, 100)) {
        val event = linkedMapOf<String, Any>(
          "id" to cursor.getLong(0).toString(),
          "calendarId" to cursor.getLong(1).toString(),
          "start" to cursor.getLong(2).toDouble(),
          "end" to cursor.getLong(3).toDouble(),
          "title" to bounded(cursor.getString(4)),
          "allDay" to (cursor.getInt(7) != 0),
        )
        put(event, "notes", bounded(cursor.getString(5)))
        put(event, "location", bounded(cursor.getString(6)))
        events += event
      }
    }
    return mapOf(
      "from" to fromMs.toDouble(),
      "to" to toMs.toDouble(),
      "events" to events,
      "reminders" to emptyList<Any>(),
      "remindersSupported" to false,
    )
  }

  fun upsert(context: Context, input: Map<String, Any?>): Map<String, Any> {
    val id = input["id"]?.toString()?.toLongOrNull()
    val calendarId = input["calendarId"]?.toString()?.toLongOrNull() ?: writableCalendar(context)
      ?: throw IllegalStateException("calendar_has_no_writable_calendar")
    val start = number(input["start"]) ?: throw IllegalArgumentException("calendar_event_start_required")
    val end = number(input["end"]) ?: (start + 60 * 60 * 1000)
    if (end <= start) throw IllegalArgumentException("calendar_event_invalid_range")
    val values = ContentValues().apply {
      put(CalendarContract.Events.CALENDAR_ID, calendarId)
      put(CalendarContract.Events.TITLE, bounded(input["title"]).ifEmpty { "Untitled event" })
      put(CalendarContract.Events.DESCRIPTION, bounded(input["notes"]))
      put(CalendarContract.Events.EVENT_LOCATION, bounded(input["location"]))
      put(CalendarContract.Events.DTSTART, start.toLong())
      put(CalendarContract.Events.DTEND, end.toLong())
      put(CalendarContract.Events.ALL_DAY, if (input["allDay"] == true) 1 else 0)
      put(
        CalendarContract.Events.EVENT_TIMEZONE,
        bounded(input["timeZone"]).ifEmpty { TimeZone.getDefault().id },
      )
    }
    val eventId = if (id == null) {
      context.contentResolver.insert(CalendarContract.Events.CONTENT_URI, values)
        ?.lastPathSegment?.toLongOrNull()
        ?: throw IllegalStateException("calendar_event_insert_failed")
    } else {
      val updated = context.contentResolver.update(
        ContentUris.withAppendedId(CalendarContract.Events.CONTENT_URI, id),
        values,
        null,
        null,
      )
      if (updated != 1) throw IllegalArgumentException("calendar_event_not_found")
      id
    }
    return mapOf(
      "id" to eventId.toString(),
      "calendarId" to calendarId.toString(),
      "title" to values.getAsString(CalendarContract.Events.TITLE),
      "start" to start,
      "end" to end,
      "allDay" to (input["allDay"] == true),
    )
  }

  private fun writableCalendar(context: Context): Long? {
    context.contentResolver.query(
      CalendarContract.Calendars.CONTENT_URI,
      arrayOf(CalendarContract.Calendars._ID),
      "${CalendarContract.Calendars.VISIBLE}=1 AND ${CalendarContract.Calendars.CALENDAR_ACCESS_LEVEL}>=?",
      arrayOf(CalendarContract.Calendars.CAL_ACCESS_CONTRIBUTOR.toString()),
      CalendarContract.Calendars.IS_PRIMARY + " DESC",
    )?.use { if (it.moveToFirst()) return it.getLong(0) }
    return null
  }
}

private fun labeled(value: Any?): List<Pair<String, String>> =
  (value as? List<*>)?.mapNotNull { item ->
    val map = item as? Map<*, *> ?: return@mapNotNull null
    val normalized = bounded(map["value"])
    if (normalized.isEmpty()) null else bounded(map["label"]) to normalized
  }?.take(20).orEmpty()

private fun bounded(value: Any?): String =
  value?.toString()?.replace(Regex("\\s+"), " ")?.trim()?.take(1024).orEmpty()

private fun number(value: Any?): Double? = (value as? Number)?.toDouble()?.takeIf { it.isFinite() }

private fun put(target: MutableMap<String, Any>, key: String, value: String) {
  if (value.isNotEmpty()) target[key] = value
}
