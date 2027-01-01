package main

import emperor "github.com/skelpo/EmperorDB/sdk/go"

func main() {
	db, err := emperor.Open("data")
	must(err)
	defer db.Close()

	settings, err := db.Bucket("settings")
	must(err)
	must(settings.Put("cover", "Night skies"))
	must(db.Commit())
}

func must(err error) {
	if err != nil {
		panic(err)
	}
}
