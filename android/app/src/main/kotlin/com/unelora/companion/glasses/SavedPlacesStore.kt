package com.unelora.companion.glasses

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

data class SavedPlace(val name: String, val latitude: Double, val longitude: Double)

object SavedPlacesStore {
    private fun file(context: Context): File = File(context.filesDir, "saved-places.json")

    fun list(context: Context): List<SavedPlace> {
        val f = file(context)
        if (!f.exists()) return emptyList()
        return runCatching {
            val array = JSONArray(f.readText())
            (0 until array.length()).map { i ->
                val obj = array.getJSONObject(i)
                SavedPlace(obj.getString("name"), obj.getDouble("latitude"), obj.getDouble("longitude"))
            }
        }.getOrDefault(emptyList())
    }

    fun save(context: Context, name: String, latitude: Double, longitude: Double) {
        val trimmed = name.trim()
        if (trimmed.isEmpty()) return
        val array = runCatching { JSONArray(file(context).readText()) }.getOrDefault(JSONArray())
        array.put(JSONObject().put("name", trimmed).put("latitude", latitude).put("longitude", longitude))
        file(context).writeText(array.toString())
    }
}
