package com.unelora.companion.glasses

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.UUID

data class KnownPerson(val name: String, val file: File)

object PeopleStore {
    private fun folder(context: Context): File = File(context.filesDir, "people").apply { mkdirs() }
    private fun index(context: Context): File = File(folder(context), "people.json")

    fun list(context: Context): List<KnownPerson> {
        val index = index(context)
        if (!index.exists()) return emptyList()
        return runCatching {
            val array = JSONArray(index.readText())
            (0 until array.length()).mapNotNull { i ->
                val obj = array.getJSONObject(i)
                val file = File(folder(context), obj.getString("file"))
                if (file.exists()) KnownPerson(obj.getString("name"), file) else null
            }
        }.getOrDefault(emptyList())
    }

    fun save(context: Context, name: String, jpeg: ByteArray) {
        val trimmed = name.trim()
        if (trimmed.isEmpty()) return
        val file = File(folder(context), "${UUID.randomUUID()}.jpg")
        file.writeBytes(jpeg)
        val index = index(context)
        val array = if (index.exists()) runCatching { JSONArray(index.readText()) }.getOrDefault(JSONArray()) else JSONArray()
        array.put(JSONObject().put("name", trimmed).put("file", file.name))
        index.writeText(array.toString())
    }
}
