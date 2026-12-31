<?php

namespace EmperorDB\Statamic;

use Statamic\Contracts\Entries\QueryBuilder;

final class EntryRepository extends \Statamic\Stache\Repositories\EntryRepository
{
    public static function bindings(): array
    {
        return array_replace(parent::bindings(), [QueryBuilder::class => EntryQuery::class]);
    }

    public function hasPreviews(): bool
    {
        return !empty($this->substitutionsById);
    }

    public function save($entry)
    {
        if (!$entry->id()) {
            $entry->id($this->stache->generateId());
        }
        app(EntryTable::class)->save([
            'id' => $entry->id(),
            'collection' => $entry->collectionHandle(),
            'site' => $entry->locale(),
            'slug' => $entry->slug(),
            'uri' => $entry->uri(),
            'origin' => $entry->origin()?->id(),
            'date' => $entry->date()?->getTimestamp(),
            'published' => $entry->published(),
            'blueprint' => $entry->blueprint()->handle(),
            'data' => $entry->data()->all(),
        ]);
    }

    public function delete($entry)
    {
        app(EntryTable::class)->delete($entry->id());
    }

    public function updateUris($collection, $ids = null)
    {
        foreach ($this->whereCollection($collection->handle()) as $entry) {
            if ($ids === null || in_array($entry->id(), (array) $ids, true)) {
                $this->save($entry);
            }
        }
    }
}
