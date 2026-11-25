package org.json;
public final class JSONObject {
    public Object opt(String k) { return null; }
    public String optString(String k) { return ""; }
    public JSONObject optJSONObject(String k) { return null; }
    public JSONObject put(String k, Object v) throws JSONException { return this; }
    public String toString() { return "{}"; }
}
